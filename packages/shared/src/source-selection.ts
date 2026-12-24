import { normalizeScopePath } from './source-url.js'

export const MAX_INCLUDE_PATHS = 2000
export const MAX_INCLUDE_PATH_LENGTH = 512

/** 安全解码 URI 片段；非法转义保留原文，避免中断探测或筛选。 */
export function safeDecodeUriComponent(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** 安全解码 pathname 中的各段，保留斜杠结构。 */
export function decodePathname(pathname: string): string {
  return pathname
    .split('/')
    .map((segment) => (segment ? safeDecodeUriComponent(segment) : ''))
    .join('/')
}

/**
 * 规范化声明式白名单路径列表：
 * - 允许传空数组或 null 表示全量收录（返回 null）；
 * - 支持可读中文路径、不带前导 `/` 的 Tag 名（自动补 `/`）、或带 `%XX` 编码的路径；
 * - 拒绝协议相对路径与含 `?` / `#` 的非法输入，并去重保序。
 */
export function normalizeIncludePaths(input?: readonly string[] | null): string[] | null {
  if (!input?.length) return null
  if (input.length > MAX_INCLUDE_PATHS) {
    throw new Error(`白名单路径数量不能超过 ${MAX_INCLUDE_PATHS} 条`)
  }
  const result: string[] = []
  const seen = new Set<string>()
  for (const raw of input) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    if (trimmed.length > MAX_INCLUDE_PATH_LENGTH * 3) {
      throw new Error(`白名单路径不能超过 ${MAX_INCLUDE_PATH_LENGTH} 个字符`)
    }
    if (trimmed.startsWith('//')) {
      throw new Error(`白名单路径不能是协议相对路径：${trimmed}`)
    }
    const candidate = safeDecodeUriComponent(trimmed)
    if (candidate.length > MAX_INCLUDE_PATH_LENGTH) {
      throw new Error(`白名单路径不能超过 ${MAX_INCLUDE_PATH_LENGTH} 个字符`)
    }
    const normalizedInput = candidate.startsWith('/') ? candidate : `/${candidate}`
    if (/[?#]/u.test(normalizedInput)) {
      throw new Error(`白名单路径不能包含查询参数或片段：${trimmed}`)
    }
    const collapsed = normalizedInput.replace(/\\+/gu, '/').replace(/\/+/gu, '/')
    const value = collapsed === '/' ? '/' : collapsed.replace(/\/+$/u, '')
    if (!value) continue
    if (value === '/') {
      // 显式包含根路径等价于不限白名单。
      return null
    }
    if (!seen.has(value)) {
      seen.add(value)
      result.push(value)
      if (result.length > MAX_INCLUDE_PATHS) {
        throw new Error(`白名单路径数量不能超过 ${MAX_INCLUDE_PATHS} 条`)
      }
    }
  }
  return result.length ? result : null
}

/** 判断逻辑路径（已解码，如 `/订单管理/Foo.md`）是否被单条白名单规则命中。 */
export function includePathMatches(rule: string, targetPath: string): boolean {
  const normalizedRule = normalizeComparablePath(rule)
  const normalizedTarget = normalizeComparablePath(targetPath)
  if (normalizedRule === '/') return true
  if (normalizedTarget === normalizedRule) return true
  if (normalizedTarget.startsWith(`${normalizedRule}/`)) return true
  // 兼容带/不带 .md/.mdx 后缀的精确文件匹配
  const ruleNoExt = stripMarkdownExt(normalizedRule)
  const targetNoExt = stripMarkdownExt(normalizedTarget)
  return ruleNoExt === targetNoExt
}

/** 判断目标逻辑路径是否命中白名单列表；未配置白名单时视为全量命中。 */
export function isPathIncluded(
  targetPath: string,
  includePaths?: readonly string[] | null
): boolean {
  if (!includePaths?.length) return true
  return includePaths.some((rule) => includePathMatches(rule, targetPath))
}

/** 判断某个逻辑路径是否被一组路径前缀（scopePath）包含。 */
export function isLogicalPathInScope(targetPath: string, scopePath = '/'): boolean {
  const scope = normalizeComparablePath(normalizeScopePath(scopePath))
  if (scope === '/') return true
  const target = normalizeComparablePath(targetPath)
  return (
    target === scope ||
    target.startsWith(`${scope}/`) ||
    stripMarkdownExt(target) === stripMarkdownExt(scope)
  )
}

/** 判断新的白名单是否完整覆盖已有白名单（防止目录前缀收窄为同名 `.md` 文件时漏判裁剪风险）。 */
export function includePathsContain(
  next: readonly string[] | null | undefined,
  current: readonly string[] | null | undefined
): boolean {
  const normalizedNext = safeNormalizeIncludeList(next)
  const normalizedCurrent = safeNormalizeIncludeList(current)
  if (!normalizedNext?.length) return true
  if (!normalizedCurrent?.length) return false
  return normalizedCurrent.every((item) =>
    normalizedNext.some((candidate) => includeRuleCoversRule(candidate, item))
  )
}

function safeNormalizeIncludeList(input?: readonly string[] | null): string[] | null {
  if (!input?.length) return null
  try {
    return normalizeIncludePaths(input)
  } catch {
    return [...input]
  }
}

function includeRuleCoversRule(parentRule: string, childRule: string): boolean {
  const parent = normalizeComparablePath(parentRule)
  const child = normalizeComparablePath(childRule)
  if (parent === '/') return true
  if (child === parent || child.startsWith(`${parent}/`)) return true
  // 只有子规则本身也是带 .md/.mdx 后缀的文件时，才允许与父规则进行去后缀互配；
  // 绝不能让 `/guide.md` 覆盖目录前缀 `/guide`。
  if (/\.(?:md|mdx)$/iu.test(child) && stripMarkdownExt(parent) === stripMarkdownExt(child)) {
    return true
  }
  return false
}

export interface ParsedOpenApiHashHint {
  rawHash?: string
  group?: string
  tag?: string
  operationId?: string
  path?: string
  segments: string[]
}

/**
 * 解析 Knife4j / Swagger UI 常见 hash 路由与 Loci 自身 OpenAPI 逻辑锚点：
 * - `#/all/订单管理/OrderController_delete` -> group/tag/operationId
 * - `#/all/订单管理` -> group/tag
 * - `#/订单管理/OrderController_delete` -> tag/operationId
 * - `#loci-openapi=...` -> path
 */
export function parseOpenApiUrlHint(input: string): ParsedOpenApiHashHint | undefined {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    return undefined
  }
  const hashIndex = input.indexOf('#')
  const rawHash = (hashIndex >= 0 ? input.slice(hashIndex) : url.hash).trim()
  if (!rawHash || rawHash === '#' || rawHash === '#/') return undefined
  if (rawHash.startsWith('#loci-openapi=')) {
    const encoded = rawHash.slice('#loci-openapi='.length)
    const path = normalizeComparablePath(safeDecodeUriComponent(encoded))
    const segments = path.split('/').filter(Boolean)
    return {
      rawHash,
      path,
      segments,
      ...(segments.length >= 2
        ? { tag: segments.at(-2), operationId: stripMarkdownExt(segments.at(-1) ?? '') }
        : {})
    }
  }
  const hashBody = rawHash.replace(/^#!?\/?/u, '').split('?')[0] ?? ''
  const segments = hashBody
    .split('/')
    .map((segment) => safeDecodeUriComponent(segment).trim())
    .filter(Boolean)
  if (!segments.length) return undefined
  if (segments.length >= 3) {
    return {
      rawHash,
      group: segments[0],
      tag: segments[1],
      operationId: segments.slice(2).join('/'),
      segments
    }
  }
  if (segments.length === 2) {
    return {
      rawHash,
      group: segments[0],
      tag: segments[1],
      segments
    }
  }
  return {
    rawHash,
    tag: segments[0],
    segments
  }
}

export function normalizeComparablePath(input: string): string {
  const decoded = decodePathname(input.trim())
  const withLeadingSlash = decoded.startsWith('/') ? decoded : `/${decoded}`
  const collapsed = withLeadingSlash.replace(/\\+/gu, '/').replace(/\/+/gu, '/')
  return collapsed === '/' ? '/' : collapsed.replace(/\/+$/u, '')
}

function stripMarkdownExt(input: string): string {
  return input.replace(/\.mdx?$/iu, '')
}

/** 判断 hostname 是否为 IPv4 或 IPv6 字面量。 */
export function isIpAddressHostname(hostname: string): boolean {
  const normalized = hostname.trim().replace(/^\[|\]$/gu, '')
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/u.test(normalized)) return true
  return normalized.includes(':')
}
