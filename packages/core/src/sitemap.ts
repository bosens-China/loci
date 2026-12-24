import { parse } from 'node-html-parser'
import { throwIfAborted } from './abort.js'
import { DEFAULT_TEXT_BODY_LIMIT_BYTES, readBoundedText } from './http-body.js'
import { fetchWithRetry } from './retry.js'
import { SsrfBlockedError } from './ssrf.js'
import { isUrlInScope } from './scope.js'
import type { FetchOptions } from './types.js'
import { isSameHostname, normalizeUrl } from './url.js'

interface SitemapDocument {
  kind: 'index' | 'urlset'
  urls: string[]
}

const maximumSitemapDepth = 3
const MAX_ROBOTS_SITEMAPS = 32

/** 解析单个 URL 集；Sitemap 索引由发现流程继续展开。 */
export function parseSitemap(
  xml: string,
  baseUrl: string,
  hostname: string,
  limit: number,
  scopePath = '/'
): string[] {
  const document = parseSitemapDocument(xml, baseUrl)
  if (document?.kind !== 'urlset') return []
  return filterPageUrls(document.urls, hostname, scopePath, limit)
}

/** 从根 Sitemap 或 Sitemap 索引中发现范围内页面。空结果表示清单不可作为权威来源。 */
export async function discoverSitemapUrls(
  firstUrl: string,
  hostname: string,
  pageLimit: number,
  options: Pick<FetchOptions, 'fetchImpl' | 'maxRetries' | 'sleep' | 'signal' | 'lookup'> = {},
  scopePath = '/'
): Promise<string[]> {
  const urls: string[] = []
  const seenPages = new Set<string>()
  const visitedSitemaps = new Set<string>()
  const limit = pageLimit + 1

  const visit = async (input: string, depth: number): Promise<void> => {
    if (depth > maximumSitemapDepth || urls.length >= limit) return
    const sitemapUrl = normalizeUrl(input)
    if (visitedSitemaps.has(sitemapUrl) || !isSameHostname(sitemapUrl, hostname)) return
    visitedSitemaps.add(sitemapUrl)

    let xml: string
    let resolvedUrl = sitemapUrl
    try {
      const response = await fetchWithRetry(sitemapUrl, { ...options, originHostname: hostname })
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        return
      }
      resolvedUrl = response.url || sitemapUrl
      xml = await readBoundedText(response, {
        kind: 'xml',
        maxBytes: DEFAULT_TEXT_BODY_LIMIT_BYTES,
        signal: options.signal
      })
    } catch (error) {
      throwIfAborted(options.signal)
      if (error instanceof SsrfBlockedError) throw error
      return
    }
    const document = parseSitemapDocument(xml, resolvedUrl)
    if (!document) return
    if (document.kind === 'urlset') {
      for (const url of filterPageUrls(document.urls, hostname, scopePath, limit)) {
        if (seenPages.has(url)) continue
        seenPages.add(url)
        urls.push(url)
        if (urls.length >= limit) break
      }
      return
    }
    for (const child of document.urls) {
      await visit(child, depth + 1)
      if (urls.length >= limit) break
    }
  }

  await visit(new URL('/sitemap.xml', firstUrl).toString(), 0)
  if (urls.length === 0) {
    const fallbackSitemaps: string[] = []
    if (scopePath && scopePath !== '/') {
      const normalizedScope = scopePath.replace(/\/+$/u, '')
      fallbackSitemaps.push(new URL(`${normalizedScope}/sitemap.xml`, firstUrl).toString())
    }
    fallbackSitemaps.push(...(await discoverRobotsSitemaps(firstUrl, hostname, options)))
    for (const candidate of fallbackSitemaps) {
      if (urls.length >= limit) break
      await visit(candidate, 0)
    }
  }
  return urls
}

/** 解析 robots.txt 中的 Sitemap: 指令，仅保留同主机地址。 */
export async function discoverRobotsSitemaps(
  firstUrl: string,
  hostname: string,
  options: Pick<FetchOptions, 'fetchImpl' | 'maxRetries' | 'sleep' | 'signal' | 'lookup'> = {}
): Promise<string[]> {
  const robotsUrl = new URL('/robots.txt', firstUrl).toString()
  let text: string
  try {
    const response = await fetchWithRetry(robotsUrl, {
      ...options,
      maxRetries: 0,
      originHostname: hostname
    })
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      return []
    }
    text = await readBoundedText(response, {
      kind: 'markdown',
      maxBytes: DEFAULT_TEXT_BODY_LIMIT_BYTES,
      signal: options.signal
    })
  } catch (error) {
    throwIfAborted(options.signal)
    if (error instanceof SsrfBlockedError) throw error
    return []
  }
  const sitemaps: string[] = []
  const seen = new Set<string>()
  for (const line of text.split(/\r?\n/u)) {
    if (sitemaps.length >= MAX_ROBOTS_SITEMAPS) break
    const match = /^\s*sitemap\s*:\s*(\S+)/iu.exec(line)
    if (!match?.[1]) continue
    try {
      const url = normalizeUrl(new URL(match[1], robotsUrl).toString())
      if (isSameHostname(url, hostname) && !seen.has(url)) {
        seen.add(url)
        sitemaps.push(url)
      }
    } catch {
      // 单个无效 Sitemap 指令不影响其余候选。
    }
  }
  return sitemaps
}

function parseSitemapDocument(xml: string, baseUrl: string): SitemapDocument | undefined {
  const root = parse(xml)
  const container = root.querySelector('urlset') ?? root.querySelector('sitemapindex')
  if (!container) return undefined
  const kind = container.tagName.toLowerCase() === 'sitemapindex' ? 'index' : 'urlset'
  const urls: string[] = []
  for (const node of container.querySelectorAll('loc')) {
    try {
      urls.push(normalizeUrl(new URL(node.text.trim(), baseUrl).toString()))
    } catch {
      // 单个无效地址不影响同一清单中的其他条目。
    }
  }
  return { kind, urls }
}

function filterPageUrls(
  inputs: readonly string[],
  hostname: string,
  scopePath: string,
  limit: number
): string[] {
  const urls: string[] = []
  const seen = new Set<string>()
  for (const url of inputs) {
    if (isUrlInScope(url, hostname, scopePath) && !seen.has(url)) {
      urls.push(url)
      seen.add(url)
    }
    if (urls.length >= limit) break
  }
  return urls
}
