import { lookup as dnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'

export type HostAddressLookup = (hostname: string) => Promise<readonly string[]>

export interface SafeTargetCheckOptions {
  /** 文档库显式配置的主机名；公开来源禁止跳转到本机回环或私网地址。 */
  originHostname?: string
  /** 注入自定义 fetch（如离线单测）时只做字面量主机校验，不发起真实 DNS 查询。 */
  skipDnsLookup?: boolean
  lookup?: HostAddressLookup
}

/** 抓取阶段拦截跨信任边界的回环、私网、链路本地与非 HTTP(S) 请求，且不可重试。 */
export class SsrfBlockedError extends Error {
  constructor(message = '目标地址指向受保护的本机或内网网络') {
    super(message)
    this.name = 'SsrfBlockedError'
  }
}

const DNS_CACHE_TTL_MS = 60_000
const MAX_DNS_CACHE_ENTRIES = 256
const dnsCache = new Map<string, { addresses: readonly string[]; expiresAt: number }>()

const defaultLookup: HostAddressLookup = async (hostname) => {
  const now = Date.now()
  const cached = dnsCache.get(hostname)
  if (cached && cached.expiresAt > now) return cached.addresses
  const records = await dnsLookup(hostname, { all: true, verbatim: true })
  const addresses = records.map((item) => item.address)
  if (dnsCache.size >= MAX_DNS_CACHE_ENTRIES) {
    const oldest = dnsCache.keys().next().value
    if (oldest !== undefined) dnsCache.delete(oldest)
  }
  dnsCache.set(hostname, { addresses, expiresAt: now + DNS_CACHE_TTL_MS })
  return addresses
}

function cleanHost(raw: string): string {
  const trimmed = raw.trim().toLowerCase().replace(/\.$/u, '')
  return trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed
}

/** 判断主机字面量（域名或 IP）是否属于本机回环、未指定、链路本地或私网网段。 */
export function isPrivateOrLocalHost(rawHostname: string): boolean {
  const host = cleanHost(rawHostname)
  if (!host) return true
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host === 'ip6-localhost' ||
    host === 'ip6-loopback'
  ) {
    return true
  }
  return isPrivateOrLocalIp(host)
}

export function isPrivateOrLocalIp(rawIp: string): boolean {
  const ip = cleanHost(rawIp).split('%')[0] ?? ''
  const version = isIP(ip)
  if (version === 4) return isPrivateIpv4(ip)
  if (version === 6) return isPrivateIpv6(ip)
  return false
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number)
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255))
    return true
  const [a, b] = [parts[0]!, parts[1]!]
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && (b === 0 || b === 168)) return true
  // 198.18.0.0/15 是本机代理工具（Clash/Surge/Sing-box）TUN Fake-IP 常用网段，并非私网或云元数据，不拦截。
  if (a >= 224) return true
  return false
}

function isPrivateIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase()
  if (normalized === '::' || normalized === '::1') return true
  const mappedIpv4 = extractEmbeddedIpv4(normalized)
  if (mappedIpv4) return isPrivateIpv4(mappedIpv4)
  if (/^(?:fc|fd)/u.test(normalized)) return true
  if (/^fe[89ab]/u.test(normalized)) return true
  if (normalized.startsWith('ff')) return true
  if (normalized.startsWith('64:ff9b:')) return true
  return false
}

function extractEmbeddedIpv4(ipv6: string): string | null {
  const dotted = /^(?:::ffff:|::)(\d{1,3}(?:\.\d{1,3}){3})$/u.exec(ipv6)
  if (dotted?.[1]) return dotted[1]
  const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/u.exec(ipv6)
  if (!hexMapped) return null
  const high = Number.parseInt(hexMapped[1]!, 16)
  const low = Number.parseInt(hexMapped[2]!, 16)
  return `${(high >> 8) & 0xff}.${high & 0xff}.${(low >> 8) & 0xff}.${low & 0xff}`
}

/**
 * 校验请求目标是否允许访问：
 * - 仅允许 HTTP/HTTPS（浏览器非导航子资源额外允许 data:/blob:）；
 * - 公开文档源严禁跳转或加载任何回环、链路本地、云元数据或私网目标；
 * - 用户显式配置为本机/内网的文档源仅允许访问其自身主机，禁止跨主机横向探测其他内网地址。
 */
export async function assertSafeTargetUrl(
  input: string,
  options: SafeTargetCheckOptions & { allowBrowserInlineScheme?: boolean } = {}
): Promise<void> {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw new SsrfBlockedError('目标 URL 格式无效')
  }
  if (options.allowBrowserInlineScheme && (url.protocol === 'data:' || url.protocol === 'blob:')) {
    return
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new SsrfBlockedError(`不支持的目标协议：${url.protocol}`)
  }

  const targetHost = cleanHost(url.hostname)
  const originHost = options.originHostname ? cleanHost(options.originHostname) : undefined
  const originIsLocal = originHost ? isPrivateOrLocalHost(originHost) : false

  if (originIsLocal) {
    if (targetHost === originHost) return
    if (isPrivateOrLocalHost(targetHost)) {
      throw new SsrfBlockedError(`禁止跨内网主机访问：${url.hostname}`)
    }
  } else if (isPrivateOrLocalHost(targetHost)) {
    throw new SsrfBlockedError(`公开文档源禁止访问本机或内网地址：${url.hostname}`)
  }

  if (isIP(targetHost) !== 0) return
  if (options.skipDnsLookup && !options.lookup) return

  const lookup = options.lookup ?? defaultLookup
  const addresses = await lookup(targetHost)
  if (!addresses.length) return
  for (const address of addresses) {
    if (isPrivateOrLocalIp(address)) {
      if (originIsLocal && cleanHost(address) === originHost) continue
      throw new SsrfBlockedError(`目标域名 ${url.hostname} 解析到了受保护的内网或本机地址`)
    }
  }
}
