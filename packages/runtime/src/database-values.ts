import {
  APP_SETTINGS_LIMITS,
  isValidBatchIntervalSeconds,
  isValidBatchIntervalRange,
  type AppSettings,
  type CreateSourceInput,
  type DocumentRecord,
  type DocumentSource,
  type DocumentSummary,
  type ResolvedSourceDiscovery
} from '@loci/shared'
import {
  DOCUMENT_SOURCE_DEFAULTS,
  DOCUMENT_SOURCE_LIMITS,
  normalizeExcludePathPattern,
  normalizeScopePath
} from '@loci/core'
import { normalizeIncludePaths } from '@loci/shared'
import { parseIncludePathsColumn } from './database-values-utils.js'
export {
  parseIncludePathsColumn,
  toFtsExpression,
  toSearchTokens
} from './database-values-utils.js'

export interface SourceRow {
  id: string
  name: string
  category: string
  version: string
  first_url: string
  fetch_mode: 'auto' | 'http' | 'browser'
  page_limit: number
  scope_path: string
  include_paths?: string | string[] | null
  exclude_path_pattern: string | null
  http_concurrency: number | null
  browser_concurrency: number | null
  icon_url: string | null
  page_count: number
  content_size: number
  updated_at: string
  last_crawled_at: string | null
  document_kind: 'web' | 'github'
  github_archive_limit_mb: number | null
  github_markdown_limit_mb: number | null
  github_default_branch: string | null
  github_revision: string | null
  resolved_discovery: ResolvedSourceDiscovery | null
}

export interface DocumentRow {
  id: string
  source_id: string
  source_name: string
  title: string
  url: string
  language: string
  crawled_at: string
  markdown: string
  relative_path: string | null
}

export type DocumentSummaryRow = Omit<DocumentRow, 'markdown'>

export function validateSettings(settings: AppSettings): AppSettings {
  if (!['auto', 'light', 'dark'].includes(settings.theme)) throw new Error('不支持的主题设置')
  validateConcurrency(settings.httpConcurrency, 'HTTP 默认并发')
  validateConcurrency(settings.browserConcurrency, '浏览器默认并发')
  if (
    !Number.isInteger(settings.maxRetries) ||
    settings.maxRetries < APP_SETTINGS_LIMITS.maxRetries.min ||
    settings.maxRetries > APP_SETTINGS_LIMITS.maxRetries.max
  ) {
    throw new Error(
      `失败重试次数必须是 ${APP_SETTINGS_LIMITS.maxRetries.min} 到 ${APP_SETTINGS_LIMITS.maxRetries.max} 之间的整数`
    )
  }
  if (!isValidBatchIntervalSeconds(settings.batchIntervalSeconds)) {
    throw new Error(
      `批次间隔必须为 ${APP_SETTINGS_LIMITS.batchIntervalSeconds.disabled}，或 ${APP_SETTINGS_LIMITS.batchIntervalSeconds.min} 到 ${APP_SETTINGS_LIMITS.batchIntervalSeconds.max} 之间的整数毫秒`
    )
  }
  if (!isValidBatchIntervalRange(settings.batchIntervalSeconds, settings.batchIntervalMaxSeconds)) {
    throw new Error('批次间隔最大值不能小于最小值')
  }
  validateMegabytes(settings.githubArchiveLimitMb, 'GitHub ZIP 默认上限')
  validateMegabytes(settings.githubMarkdownLimitMb, 'GitHub Markdown 默认上限')
  return settings
}

export function validateSourceInput(input: CreateSourceInput): void {
  const nameLength = input.name.trim().length
  if (nameLength < DOCUMENT_SOURCE_LIMITS.nameLength.min) throw new Error('文档源名称不能为空')
  if (nameLength > DOCUMENT_SOURCE_LIMITS.nameLength.max) {
    throw new Error(`文档源名称不能超过 ${DOCUMENT_SOURCE_LIMITS.nameLength.max} 个字符`)
  }
  if (
    !Number.isInteger(input.pageLimit) ||
    input.pageLimit < DOCUMENT_SOURCE_LIMITS.pageLimit.min ||
    input.pageLimit > DOCUMENT_SOURCE_LIMITS.pageLimit.max
  ) {
    throw new Error(
      `页面上限必须在 ${DOCUMENT_SOURCE_LIMITS.pageLimit.min} 到 ${DOCUMENT_SOURCE_LIMITS.pageLimit.max} 之间`
    )
  }
  if (!['auto', 'http', 'browser'].includes(input.mode)) throw new Error('不支持的抓取方式')
  if (input.kind && !['web', 'github'].includes(input.kind)) throw new Error('不支持的文档来源类型')
  normalizeScopePath(input.scopePath ?? DOCUMENT_SOURCE_DEFAULTS.scopePath)
  normalizeIncludePaths(input.includePaths)
  normalizeExcludePathPattern(input.excludePathPattern)
  if (input.httpConcurrency !== null) validateConcurrency(input.httpConcurrency, '文档源 HTTP 并发')
  if (input.browserConcurrency !== null) {
    validateConcurrency(input.browserConcurrency, '文档源浏览器并发')
  }
  if (input.githubArchiveLimitMb != null) {
    validateMegabytes(input.githubArchiveLimitMb, 'GitHub ZIP 上限')
  }
  if (input.githubMarkdownLimitMb != null) {
    validateMegabytes(input.githubMarkdownLimitMb, 'GitHub Markdown 上限')
  }
}

export function formatDate(value: string): string {
  return new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(value)
  )
}

export function toDocumentSource(row: SourceRow): DocumentSource {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    version: row.version,
    url: row.first_url,
    mode: row.fetch_mode,
    status: Number(row.page_count) > 0 ? 'healthy' : 'attention',
    pages: Number(row.page_count),
    contentSize: Number(row.content_size),
    pageLimit: Number(row.page_limit),
    scopePath: row.scope_path,
    includePaths: parseIncludePathsColumn(row.include_paths),
    excludePathPattern: row.exclude_path_pattern ?? null,
    updatedAt:
      row.last_crawled_at && row.last_crawled_at > row.updated_at
        ? row.last_crawled_at
        : row.updated_at,
    lastUpdated: row.last_crawled_at ? formatDate(row.last_crawled_at) : '尚未更新',
    httpConcurrency: row.http_concurrency === null ? null : Number(row.http_concurrency),
    browserConcurrency: row.browser_concurrency === null ? null : Number(row.browser_concurrency),
    iconUrl: row.icon_url,
    kind: row.document_kind,
    githubArchiveLimitMb:
      row.github_archive_limit_mb === null ? null : Number(row.github_archive_limit_mb),
    githubMarkdownLimitMb:
      row.github_markdown_limit_mb === null ? null : Number(row.github_markdown_limit_mb),
    githubDefaultBranch: row.github_default_branch,
    githubRevision: row.github_revision,
    resolvedDiscovery: row.resolved_discovery
  }
}

export function toDocumentSummary(row: DocumentSummaryRow): DocumentSummary {
  const path = row.relative_path
    ? row.relative_path.split('/').filter(Boolean)
    : new URL(row.url).pathname.split('/').filter(Boolean)
  return {
    id: row.id,
    sourceId: row.source_id,
    sourceName: row.source_name,
    title: row.title,
    url: row.url,
    ...(row.relative_path ? { relativePath: row.relative_path } : {}),
    folder: path.slice(0, -1).join(' / ') || row.source_name,
    language: row.language,
    updatedAt: row.crawled_at
  }
}

export function toDocumentRecord(row: DocumentRow): DocumentRecord {
  return { ...toDocumentSummary(row), content: row.markdown }
}

function validateConcurrency(value: number, label: string): void {
  if (
    !Number.isInteger(value) ||
    value < APP_SETTINGS_LIMITS.concurrency.min ||
    value > APP_SETTINGS_LIMITS.concurrency.max
  ) {
    throw new Error(
      `${label}必须是 ${APP_SETTINGS_LIMITS.concurrency.min} 到 ${APP_SETTINGS_LIMITS.concurrency.max} 之间的整数`
    )
  }
}

function validateMegabytes(value: number, label: string): void {
  if (
    !Number.isInteger(value) ||
    value < APP_SETTINGS_LIMITS.githubSizeMb.min ||
    value > APP_SETTINGS_LIMITS.githubSizeMb.max
  ) {
    throw new Error(
      `${label}必须是 ${APP_SETTINGS_LIMITS.githubSizeMb.min} 到 ${APP_SETTINGS_LIMITS.githubSizeMb.max} 之间的整数 MB`
    )
  }
}
