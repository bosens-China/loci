import { createPathExclusionMatcher } from '@loci/shared'
import { throwIfAborted } from './abort.js'
import { OPENAPI_JSON_BODY_LIMIT_BYTES, readBoundedText } from './http-body.js'
import {
  createOpenApiDocumentProjection,
  type OpenApiProjectionOptions,
  type ProjectedOpenApiDocument
} from './openapi-documents.js'
import { objectValue, stringValue } from './openapi-values.js'
import { isImmediateStaticHostname } from './page-parser.js'
import { fetchWithRetry } from './retry.js'
import { SsrfBlockedError } from './ssrf.js'
export { fetchOpenApiTargetDocuments, resolveOpenApiTitle } from './openapi-targets.js'
import type {
  CrawlFailure,
  CrawlNode,
  CrawlProgress,
  CrawledDocument,
  FetchOptions,
  HttpCrawlOptions
} from './types.js'

export type OpenApiDocument = Record<string, unknown>

export interface OpenApiEntry {
  url: string
  title: string
  productTitle?: string
  version?: string
  description?: string
  document: OpenApiDocument
  groupName?: string
}

interface OpenApiFetchOptions {
  fetchImpl?: FetchOptions['fetchImpl']
  lookup?: FetchOptions['lookup']
  signal?: AbortSignal
}

interface FetchedJson {
  requestedUrl: string
  url: string
  value: unknown
}

interface ConfigTarget {
  url: string
  name?: string
}

const candidatePaths = [
  '/openapi.json',
  '/v3/api-docs/swagger-config',
  '/v3/api-docs',
  '/swagger-resources',
  '/v2/api-docs'
] as const

const operationPagePatterns = [
  /\/(?:docs|redoc)\/?$/u,
  /\/doc\.html$/u,
  /\/swagger(?:-ui)?(?:\/index\.html|\.html)?\/?$/u,
  /\/(?:v[23]\/api-docs|api-docs)(?:\/swagger-config)?\/?$/u,
  /\/swagger-resources\/?$/u,
  /\/openapi(?:\.json)?\/?$/u
] as const

/** URL 特征只决定是否探测，最终仍以返回的 JSON 结构为准。 */
export function looksLikeOpenApiDocumentationUrl(input: string): boolean {
  try {
    const pathname = new URL(input).pathname.toLowerCase()
    return operationPagePatterns.some((pattern) => pattern.test(pathname))
  } catch {
    return false
  }
}

export function toOpenApiLogicalUrl(baseUrl: string, relativePath: string): string {
  const encoded = relativePath
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  return new URL(`/${encoded}`, baseUrl).toString()
}

export function hasSurvivingOpenApiDocuments(
  entries: readonly OpenApiEntry[],
  baseUrl: string,
  excludePathPattern?: string | null,
  options: Pick<OpenApiProjectionOptions, 'scopePath' | 'includePaths'> = {}
): boolean {
  if (!entries.length) return false
  const isExcluded = createPathExclusionMatcher(excludePathPattern)
  const hasFilter = Boolean(
    isExcluded || options.includePaths?.length || (options.scopePath && options.scopePath !== '/')
  )
  if (!hasFilter) return true
  const specEntries = isExcluded ? entries.filter((entry) => !isExcluded(entry.url)) : entries
  if (!specEntries.length) return false
  const projection = createOpenApiDocumentProjection(specEntries, {
    baseUrl,
    scopePath: options.scopePath,
    includePaths: options.includePaths,
    excludePathPattern
  })
  return projection.total > 0
}

/** GitHub/GitLab Pages 之后、普通网页之前发现同 hostname 的 OpenAPI JSON。 */
export async function discoverOpenApiEntries(
  firstUrl: string,
  hostname: string,
  options: OpenApiFetchOptions = {}
): Promise<OpenApiEntry[]> {
  if (isImmediateStaticHostname(hostname) || !looksLikeOpenApiDocumentationUrl(firstUrl)) {
    return []
  }
  throwIfAborted(options.signal)

  const entryUrl = withoutHash(firstUrl)
  const candidates = uniqueUrls([
    entryUrl,
    ...candidatePaths.map((path) => new URL(path, firstUrl).toString())
  ])
  const firstBatch = await fetchJsonBatch(candidates, hostname, options)
  const direct = firstBatch.find(
    (candidate) => candidate.requestedUrl === entryUrl && isOpenApiDocument(candidate.value)
  )
  if (direct) {
    const entries = new Map<string, OpenApiEntry>()
    addEntry(entries, direct)
    return [...entries.values()]
  }

  const fallbackEntries = new Map<string, OpenApiEntry>()
  const targets: ConfigTarget[] = []

  for (const candidate of firstBatch) {
    throwIfAborted(options.signal)
    if (isOpenApiDocument(candidate.value)) {
      addEntry(fallbackEntries, candidate)
      continue
    }
    targets.push(...extractConfigTargets(candidate.value, candidate.url, hostname))
  }

  const configNames = new Map(targets.map((target) => [target.url, target.name]))
  const configBatch = await fetchJsonBatch(
    uniqueUrls(targets.map((target) => target.url)),
    hostname,
    options
  )
  const configuredEntries = new Map<string, OpenApiEntry>()
  for (const candidate of configBatch) {
    throwIfAborted(options.signal)
    if (isOpenApiDocument(candidate.value)) {
      addEntry(configuredEntries, candidate, configNames.get(candidate.url))
    }
  }

  return [...(configuredEntries.size ? configuredEntries : fallbackEntries).values()]
}

/** OpenAPI 规范是权威来源；按白名单、排除规则及递归 `$ref` 闭包筛选后转换，不再递归发现网页。 */
export async function crawlOpenApiSource(
  options: HttpCrawlOptions,
  entries: readonly OpenApiEntry[]
): Promise<CrawlProgress> {
  const isExcluded = createPathExclusionMatcher(options.excludePathPattern)
  const specEntries = isExcluded ? entries.filter((entry) => !isExcluded(entry.url)) : entries
  if (!specEntries.length) {
    throw new Error(
      '没有可收录的 OpenAPI 文档，请先运行 loci inspect <url> --items 查看可读路径和 Tag'
    )
  }

  const projection = createOpenApiDocumentProjection(specEntries, {
    baseUrl: options.firstUrl,
    scopePath: options.scopePath,
    includePaths: options.includePaths,
    excludePathPattern: options.excludePathPattern
  })
  const totalProjected = projection.total
  const projectedDocuments: Iterable<ProjectedOpenApiDocument> = projection.documents

  const queued = Math.min(totalProjected, options.pageLimit)
  if (!queued) {
    throw new Error(
      '没有匹配的 OpenAPI 文档，请先运行 loci inspect <url> --items 查看可读路径和 Tag'
    )
  }

  const crawledAt = new Date().toISOString()
  const documents: CrawledDocument[] = []
  const progress: CrawlProgress = {
    queued,
    processed: 0,
    succeeded: 0,
    failed: 0,
    limitReached: totalProjected > options.pageLimit
  }
  const failures: CrawlFailure[] = []
  const rootId = options.firstNodeId ?? options.firstUrl

  let index = 0
  for (const projected of projectedDocuments) {
    if (index >= options.pageLimit) break
    const document: CrawledDocument = {
      ...projected,
      language: 'und',
      crawledAt,
      fetchMode: 'http'
    }
    documents.push(document)
    throwIfAborted(options.signal)
    await options.waitIfPaused?.()
    throwIfAborted(options.signal)
    const node: CrawlNode = {
      id: index === 0 ? rootId : document.url,
      url: document.url,
      title: document.title,
      status: 'running',
      ...(index > 0 ? { parentId: rootId } : {})
    }
    options.onProgress?.({ ...progress, node: { ...node } })
    try {
      throwIfAborted(options.signal)
      if (!options.onSnapshot) await options.onDocument(document)
      progress.succeeded += 1
      node.status = 'success'
    } catch (error) {
      throwIfAborted(options.signal)
      const failure: CrawlFailure = {
        url: document.url,
        reason: 'request_error',
        message: error instanceof Error ? error.message : 'OpenAPI 文档保存失败',
        retryable: false
      }
      failures.push(failure)
      progress.failed += 1
      node.status = 'failed'
      await options.onError?.(failure)
    }
    progress.processed += 1
    options.onProgress?.({ ...progress, node: { ...node } })
    index += 1
    if (progress.processed % 10 === 0 || progress.processed === progress.queued) {
      await options.onCheckpoint?.({ pendingUrls: [] })
    }
  }

  if (options.onSnapshot) {
    throwIfAborted(options.signal)
    await options.onSnapshot(documents)
  }

  const completed = failures.length ? { ...progress, failures } : progress
  options.onProgress?.(completed)
  return completed
}

export function isOpenApiDocument(input: unknown): input is OpenApiDocument {
  const document = objectValue(input)
  if (!document || !objectValue(document.info) || !objectValue(document.paths)) return false
  return typeof document.openapi === 'string' || typeof document.swagger === 'string'
}

function addEntry(
  entries: Map<string, OpenApiEntry>,
  candidate: FetchedJson,
  groupName?: string
): void {
  if (!isOpenApiDocument(candidate.value)) return
  const info = objectValue(candidate.value.info)
  const productTitle = stringValue(info?.title) || new URL(candidate.url).hostname
  const version = stringValue(info?.version)
  const description = stringValue(info?.description)
  const title =
    groupName && groupName !== productTitle ? `${productTitle} · ${groupName}` : productTitle
  entries.set(candidate.url, {
    url: candidate.url,
    title,
    productTitle,
    ...(version ? { version } : {}),
    ...(description ? { description } : {}),
    document: candidate.value,
    ...(groupName ? { groupName } : {})
  })
}

function extractConfigTargets(input: unknown, baseUrl: string, hostname: string): ConfigTarget[] {
  const rawTargets: Array<{ url?: unknown; name?: unknown }> = []
  if (Array.isArray(input)) {
    for (const item of input) {
      const value = objectValue(item)
      if (value) rawTargets.push({ url: value.location ?? value.url, name: value.name })
    }
  } else {
    const value = objectValue(input)
    if (!value) return []
    if (typeof value.url === 'string') rawTargets.push({ url: value.url })
    if (Array.isArray(value.urls)) {
      for (const item of value.urls) {
        const target = objectValue(item)
        if (target) rawTargets.push({ url: target.url, name: target.name })
      }
    }
  }

  const targets: ConfigTarget[] = []
  for (const target of rawTargets) {
    if (typeof target.url !== 'string') continue
    try {
      const url = withoutHash(new URL(target.url, baseUrl).toString())
      if (new URL(url).hostname.toLowerCase() !== hostname.toLowerCase()) continue
      targets.push({ url, ...(typeof target.name === 'string' ? { name: target.name } : {}) })
    } catch {
      // 单个无效分组地址不影响其他规范。
    }
  }
  return targets
}

async function fetchJsonBatch(
  urls: readonly string[],
  hostname: string,
  options: OpenApiFetchOptions
): Promise<FetchedJson[]> {
  const settled = await Promise.allSettled(urls.map((url) => fetchJson(url, hostname, options)))
  throwIfAborted(options.signal)
  return settled.flatMap((result) => {
    if (result.status !== 'fulfilled' || !result.value) return []
    try {
      return new URL(result.value.url).hostname.toLowerCase() === hostname.toLowerCase()
        ? [result.value]
        : []
    } catch {
      return []
    }
  })
}

async function fetchJson(
  url: string,
  hostname: string,
  options: OpenApiFetchOptions
): Promise<FetchedJson | undefined> {
  try {
    const response = await fetchWithRetry(url, {
      fetchImpl: options.fetchImpl,
      lookup: options.lookup,
      originHostname: hostname,
      signal: options.signal,
      maxRetries: 0,
      timeoutMs: 30_000,
      headers: { accept: 'application/json, application/vnd.oai.openapi+json' }
    })
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      return undefined
    }
    const text = await readBoundedText(response, {
      kind: 'json',
      maxBytes: OPENAPI_JSON_BODY_LIMIT_BYTES,
      signal: options.signal
    })
    const value: unknown = JSON.parse(text)
    return { requestedUrl: url, url: withoutHash(response.url || url), value }
  } catch (error) {
    throwIfAborted(options.signal)
    if (error instanceof SsrfBlockedError) throw error
    return undefined
  }
}

function uniqueUrls(urls: readonly string[]): string[] {
  return [...new Set(urls)]
}

function withoutHash(input: string): string {
  const url = new URL(input)
  url.hash = ''
  return url.toString()
}
