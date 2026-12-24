import { extractGithubUrlScopePath, parseGithubRepositoryUrl } from './github-url.js'
import { isIpAddressHostname } from './source-selection.js'

export interface SourceScopeOption {
  label: string
  value: string
}

const genericSubdomains = new Set(['api', 'developer', 'developers', 'doc', 'docs', 'guide', 'www'])

const openApiEntryPatterns = [
  /\/doc\.html$/iu,
  /\/swagger(?:-ui)?(?:\/index\.html|\.html)?\/?$/iu,
  /\/(?:v[23]\/api-docs|api-docs)(?:\/swagger-config)?\/?$/iu,
  /\/swagger-resources\/?$/iu,
  /\/openapi(?:\.json|\.ya?ml)?\/?$/iu,
  /\/swagger(?:\.json|\.ya?ml)\/?$/iu,
  /\/redoc(?:\/index\.html|\.html)?\/?$/iu
] as const

const webFileExtensionPattern = /\.(?:html?|xhtml|php|aspx?|jsp|mdx?|txt|xml|json|ya?ml|pdf)$/iu

const genericTitleSegments = new Set([
  'home',
  'index',
  'intro',
  'introduction',
  'overview',
  'welcome',
  'docs',
  'documentation',
  'getting started',
  'guide',
  'api',
  'api reference',
  'reference',
  '首页',
  '主页',
  '概览',
  '概述',
  '简介',
  '文档',
  '快速开始',
  '欢迎'
])

/** 判断 URL pathname 是否为明确的 OpenAPI/Swagger/Knife4j/ReDoc 入口或规范文件。 */
export function isOpenApiEntryPathname(pathname: string): boolean {
  const normalized = pathname.trim().toLowerCase()
  return openApiEntryPatterns.some((pattern) => pattern.test(normalized))
}

/**
 * 从普通网页入口 URL 推导默认收敛目录：
 * - OpenAPI 入口页与根路径返回 `/`；
 * - 目录路径（如 `/api/`、`/docs/latest/`、`/docs`）保留原目录；
 * - 单文件页面（如 `/fts5.html`、`/api/fs.html`）返回其所在目录。
 */
export function extractWebUrlScopePath(input: string): string {
  const url = sourceUrl(input)
  if (!url) return '/'
  if (parseGithubRepositoryUrl(input)) return extractGithubUrlScopePath(input)
  if (isOpenApiEntryPathname(url.pathname)) return '/'
  const segments = url.pathname.split('/').filter(Boolean)
  if (!segments.length) return '/'
  const last = segments.at(-1) ?? ''
  const scopedSegments = webFileExtensionPattern.test(last) ? segments.slice(0, -1) : segments
  if (!scopedSegments.length) return '/'
  return normalizeScopePath(`/${scopedSegments.join('/')}`)
}

/**
 * 轻量清洗自动提取的文档库标题：去除零宽字符、重复段（如 `FastAPI - FastAPI`）、
 * 通用首页前缀（如 `Intro | Site`）及过长副标题噪音，同时保留有意义的短中英文标题。
 */
export function cleanAutoSourceTitle(raw: string): string {
  const normalized = raw
    .replace(/[\u200B-\u200D\uFEFF]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
  if (!normalized) return ''
  const parts = normalized
    .split(/\s+(?:[-–—|·•]|::)\s+/u)
    .map((part) => part.trim())
    .filter(Boolean)
  if (parts.length <= 1) return normalized

  const deduped: string[] = []
  for (const part of parts) {
    const prev = deduped.at(-1)
    if (prev && prev.toLowerCase() === part.toLowerCase()) continue
    deduped.push(part)
  }
  // 去除首尾重复品牌段（如 `Vue.js - The Progressive JavaScript Framework | Vue.js`）
  if (deduped.length >= 3 && deduped[0]!.toLowerCase() === deduped.at(-1)!.toLowerCase()) {
    deduped.pop()
  }
  if (deduped.length === 1) return deduped[0] ?? normalized
  if (deduped.length === 2) {
    const [first, second] = deduped as [string, string]
    const firstLower = first.toLowerCase()
    const secondLower = second.toLowerCase()
    if (genericTitleSegments.has(firstLower) || firstLower.startsWith('welcome to ')) {
      return second
    }
    if (
      genericTitleSegments.has(secondLower) ||
      (first.length <= 24 && (second.length > 32 || second.length > first.length * 2.5))
    ) {
      return first
    }
  }
  return deduped.join(' - ')
}

function sourceUrl(input: string): URL | undefined {
  try {
    const url = new URL(input.trim())
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : undefined
  } catch {
    return undefined
  }
}

/** 从主域名生成易编辑的默认名称；IP 地址保留完整主机名，常见文档子域名会被忽略。 */
export function deriveSourceName(input: string): string {
  const url = sourceUrl(input)
  if (!url) return ''
  const hostname = url.hostname.toLowerCase()
  if (isIpAddressHostname(hostname)) return hostname
  const labels = hostname.split('.').filter(Boolean)
  if (labels.length === 1) return labels[0] ?? ''
  const first = labels[0] ?? ''
  return genericSubdomains.has(first) && labels.length > 2 ? (labels[1] ?? first) : first
}

/** 从 URL 最后一个路径段生成候选标题，Markdown 清单可按需去除扩展名。 */
export function deriveUrlPathTitle(input: string, stripMarkdownExtension = false): string {
  const url = new URL(input)
  const segment = url.pathname.split('/').filter(Boolean).at(-1) || url.hostname
  let title = segment
  try {
    title = decodeURIComponent(segment)
  } catch {
    // 非法转义保留原始路径，不应影响页面发现。
  }
  return stripMarkdownExtension ? title.replace(/\.(?:md|markdown)$/iu, '') || url.hostname : title
}

/** 把 URL 路径转换为从整站/整仓到当前路径的离散收录范围。 */
export function getSourceScopeOptions(input: string): SourceScopeOption[] {
  const url = sourceUrl(input)
  if (!url) return []
  if (parseGithubRepositoryUrl(input)) {
    const scopePath = extractGithubUrlScopePath(input)
    const options: SourceScopeOption[] = [{ label: '整个仓库', value: '/' }]
    let path = ''
    for (const segment of scopePath.split('/').filter(Boolean)) {
      path += `/${segment}`
      options.push({ label: path, value: path })
    }
    return options
  }
  const options: SourceScopeOption[] = [{ label: '整个站点', value: '/' }]
  let path = ''
  for (const segment of url.pathname.split('/').filter(Boolean)) {
    path += `/${segment}`
    options.push({ label: path, value: path })
  }
  return options
}

/** 统一收录路径，根路径始终表示整个站点；拒绝协议相对路径、查询参数与片段，并解码为可读中文路径。 */
export function normalizeScopePath(input: string): string {
  const value = input.trim() || '/'
  if (!value.startsWith('/') || value.startsWith('//') || /[?#]/u.test(value)) {
    throw new Error('收录范围必须是站点内路径')
  }
  const pathname = new URL(value, 'https://loci.invalid').pathname.replace(/\/+/gu, '/')
  const normalized = pathname === '/' ? '/' : pathname.replace(/\/+$/u, '')
  return normalized
    .split('/')
    .map((segment) => {
      if (!segment) return ''
      try {
        return decodeURIComponent(segment)
      } catch {
        return segment
      }
    })
    .join('/')
}

/** 判断父范围是否完整包含子范围，用于区分扩大范围与可能裁剪正文的变更。 */
export function scopePathContains(parent: string, child: string): boolean {
  try {
    const normalizedParent = normalizeScopePath(parent)
    const normalizedChild = normalizeScopePath(child)
    return (
      normalizedParent === '/' ||
      normalizedParent === normalizedChild ||
      normalizedChild.startsWith(`${normalizedParent}/`)
    )
  } catch {
    return false
  }
}
