import { setTimeout as wait } from 'node:timers/promises'
import { createPathExclusionMatcher, DOCUMENT_SOURCE_LIMITS } from '@loci/shared'
import { abortableSleep, throwIfAborted } from './abort.js'
export { createBatchIntervalController, type BatchIntervalOptions } from './batch-interval.js'
export {
  DEFAULT_TEXT_BODY_LIMIT_BYTES,
  NonRetryableBodyError,
  OPENAPI_JSON_BODY_LIMIT_BYTES,
  isSupportedBodyContentType,
  readBoundedText
} from './http-body.js'
export { fetchHttpPage } from './http-page.js'
export { isImmediateStaticHostname, parsePage } from './page-parser.js'
export {
  fetchWithRetry,
  isNonRetryableError,
  isRetryableStatus,
  NonRetryableFetchError,
  retryAfterMs
} from './retry.js'
export { discoverSitemapUrls, parseSitemap } from './sitemap.js'
export {
  assertSafeTargetUrl,
  isPrivateOrLocalHost,
  isPrivateOrLocalIp,
  SsrfBlockedError,
  type HostAddressLookup,
  type SafeTargetCheckOptions
} from './ssrf.js'
export { getHostname, isAllowedNavigation, isSameHostname, normalizeUrl } from './url.js'
import { CRAWL_EXECUTION_DEFAULTS, executeCrawlTasks } from './crawl-executor.js'
import { fetchHttpPage } from './http-page.js'
import { isNonRetryableError, isRetryableStatus, retryAfterMs } from './retry.js'
import { discoverSitemapUrls } from './sitemap.js'
import { isUrlInScope } from './scope.js'
import type {
  CrawledDocument,
  CrawledPage,
  CrawlFailure,
  CrawlNode,
  CrawlProgress,
  HttpCrawlOptions
} from './types.js'
import { normalizeUrl } from './url.js'

export type {
  CrawledDocument,
  CrawledPage,
  CrawlCheckpoint,
  CrawlDuplicate,
  CrawlFailure,
  CrawlNode,
  CrawlProgress,
  FetchOptions,
  HttpCrawlOptions,
  ParsedPage
} from './types.js'

interface CrawlRunnerOptions extends HttpCrawlOptions {
  concurrency: number
  fetchMode: CrawledDocument['fetchMode']
  sitemapUrls?: readonly string[]
  followPageLinks?: boolean
  fetchPage: (url: string) => Promise<CrawledPage>
}

interface QueueItem {
  id: string
  url: string
  parentId?: string
}

interface SlashContentCandidate {
  url: string
  markdown: string
  saved: Promise<void>
}

export async function crawlHttpSource(options: HttpCrawlOptions): Promise<CrawlProgress> {
  const sitemapDiscoveryLimit = options.excludePathPattern
    ? DOCUMENT_SOURCE_LIMITS.pageLimit.max
    : options.pageLimit
  const discoveredSitemapUrls = await discoverSitemapUrls(
    options.firstUrl,
    options.hostname,
    sitemapDiscoveryLimit,
    {
      fetchImpl: options.fetch,
      lookup: options.lookup,
      maxRetries: options.maxRetries,
      sleep: options.sleep,
      signal: options.signal
    },
    options.scopePath
  )
  const isExcluded = createPathExclusionMatcher(options.excludePathPattern)
  const sitemapUrls = isExcluded
    ? discoveredSitemapUrls.filter((url) => !isExcluded(url))
    : discoveredSitemapUrls
  return runCrawlQueue({
    ...options,
    concurrency: options.concurrency ?? CRAWL_EXECUTION_DEFAULTS.httpConcurrency,
    fetchMode: 'http',
    sitemapUrls,
    followPageLinks: sitemapUrls.length === 0,
    fetchPage: (url) =>
      fetchHttpPage(url, {
        fetchImpl: options.fetch,
        lookup: options.lookup,
        originHostname: options.hostname,
        maxRetries: 0,
        sleep: options.sleep,
        signal: options.signal
      })
  })
}

export async function runCrawlQueue(options: CrawlRunnerOptions): Promise<CrawlProgress> {
  const firstUrl = normalizeUrl(options.firstUrl)
  const firstNodeId = options.firstNodeId ?? firstUrl
  const queue: QueueItem[] = []
  const seen = new Set<string>()
  const savedUrls = new Map<string, Promise<void>>()
  const slashCandidates = new Map<string, SlashContentCandidate>()
  const isExcluded = createPathExclusionMatcher(options.excludePathPattern)
  let limitReached = false

  const enqueue = (input: string, parentId?: string, id?: string): QueueItem | undefined => {
    let url: string
    try {
      url = normalizeUrl(input)
      if (
        !isUrlInScope(url, options.hostname, options.scopePath) ||
        isExcluded?.(url) ||
        seen.has(url)
      ) {
        return undefined
      }
    } catch {
      return undefined
    }
    if (seen.size >= options.pageLimit) {
      limitReached = true
      return undefined
    }
    seen.add(url)
    const item = { id: id ?? url, url, ...(parentId ? { parentId } : {}) }
    queue.push(item)
    return item
  }

  if (isExcluded?.(firstUrl)) throw new Error('起始页面被排除路径正则命中')
  enqueue(firstUrl, undefined, firstNodeId)
  for (const url of options.sitemapUrls ?? []) enqueue(url, firstNodeId)
  for (const url of options.initialUrls ?? []) enqueue(url)

  const progress: CrawlProgress = {
    queued: queue.length,
    processed: 0,
    succeeded: 0,
    failed: 0,
    limitReached
  }
  const failures: CrawlFailure[] = []
  let seedPage = options.seedPage
  const processPage = async (
    item: QueueItem,
    addTask: (item: QueueItem) => Promise<void>
  ): Promise<void> => {
    throwIfAborted(options.signal)
    const node: CrawlNode = {
      id: item.id,
      url: item.url,
      title: item.url,
      status: 'running',
      ...(item.parentId ? { parentId: item.parentId } : {})
    }
    options.onProgress?.({ ...progress, node: { ...node } })

    let failure: (CrawlFailure & { missing?: boolean }) | undefined
    try {
      const useSeed = seedPage !== undefined && (seedPage.url === item.url || item.url === firstUrl)
      const result = useSeed ? seedPage! : await options.fetchPage(item.url)
      if (useSeed) seedPage = undefined
      const page = result.page
      if (!result.nonRetryable && isRetryableStatus(result.status)) {
        throw new PageRequestError(result.status, result.retryAfter)
      }
      const resolvedUrl = safeNormalizeUrl(result.url)
      if (!resolvedUrl || !isUrlInScope(resolvedUrl, options.hostname, options.scopePath)) {
        failure = {
          url: item.url,
          reason: 'out_of_scope_redirect',
          message: result.errorMessage ?? '页面跳转到了文档库范围之外',
          retryable: false,
          redirectUrl: resolvedUrl ?? result.url
        }
      } else if (isExcluded?.(resolvedUrl)) {
        failure = {
          url: item.url,
          reason: 'out_of_scope_redirect',
          message: '页面跳转到了排除路径',
          retryable: false,
          redirectUrl: resolvedUrl
        }
      } else {
        node.url = resolvedUrl
      }
      if (!failure && (result.status === 404 || result.status === 410)) {
        failure = {
          url: item.url,
          reason: 'not_found',
          message: `页面返回 HTTP ${result.status}`,
          retryable: false,
          statusCode: result.status,
          missing: true
        }
      } else if (!failure && (result.status < 200 || result.status >= 300 || !page)) {
        failure = {
          url: item.url,
          reason: result.nonRetryable && result.status === 0 ? 'request_error' : 'http_error',
          message:
            result.errorMessage ??
            (result.status ? `页面返回 HTTP ${result.status}` : '页面未返回可解析内容'),
          retryable:
            !result.nonRetryable &&
            (result.status === 0 ||
              result.status === 408 ||
              result.status === 429 ||
              result.status >= 500),
          ...(result.status ? { statusCode: result.status } : {})
        }
      } else if (!failure && page) {
        throwIfAborted(options.signal)
        node.title = page.title
        const redirectedFrom = node.url !== item.url ? item.url : undefined
        const existingExact = savedUrls.get(node.url)
        let duplicate = false
        if (existingExact) {
          duplicate = true
          await existingExact
          if (redirectedFrom) {
            await options.onDuplicate?.({ url: redirectedFrom, duplicateOf: node.url })
          }
        } else {
          const slashKey = trailingSlashGroup(node.url)
          const candidate = slashKey ? slashCandidates.get(slashKey) : undefined
          duplicate = candidate?.markdown === page.markdown
          if (duplicate && candidate) {
            await candidate.saved
            if (node.url !== candidate.url) {
              await options.onDuplicate?.({ url: node.url, duplicateOf: candidate.url })
            }
            if (redirectedFrom && redirectedFrom !== candidate.url) {
              await options.onDuplicate?.({ url: redirectedFrom, duplicateOf: candidate.url })
            }
          } else {
            const saved = Promise.resolve().then(() =>
              options.onDocument({
                url: node.url,
                title: page.title,
                language: page.language,
                markdown: page.markdown,
                crawledAt: new Date().toISOString(),
                fetchMode: options.fetchMode
              })
            )
            savedUrls.set(node.url, saved)
            if (slashKey && !candidate) {
              // 写入完成前占位，避免并行处理斜杠变体时同时保存相同正文。
              slashCandidates.set(slashKey, { url: node.url, markdown: page.markdown, saved })
            }
            try {
              await saved
            } catch (error) {
              if (savedUrls.get(node.url) === saved) savedUrls.delete(node.url)
              if (slashKey && slashCandidates.get(slashKey)?.saved === saved)
                slashCandidates.delete(slashKey)
              throw error
            }
            if (redirectedFrom) {
              await options.onDuplicate?.({ url: redirectedFrom, duplicateOf: node.url })
            }
          }
        }
        progress.succeeded += 1
        node.status = 'success'
        if (!duplicate && options.followPageLinks !== false) {
          for (const link of page.links) {
            const next = enqueue(link, item.id)
            if (next) {
              progress.queued = queue.length
              await addTask(next)
            }
          }
        }
      }
    } catch (error) {
      throwIfAborted(options.signal)
      if (!isNonRetryableError(error)) throw error
      failure = {
        url: item.url,
        reason: 'request_error',
        message: error instanceof Error ? error.message : '请求失败',
        retryable: false
      }
    }

    try {
      throwIfAborted(options.signal)
      if (failure) {
        failures.push(failure)
        progress.failed += 1
        progress.processed += 1
        node.status = 'failed'
        await options.onError?.(failure)
      } else {
        progress.processed += 1
      }
    } finally {
      progress.limitReached = limitReached
      options.onProgress?.({ ...progress, node: { ...node } })
    }
  }

  await executeCrawlTasks({
    tasks: [...queue],
    concurrency: options.concurrency,
    maxRetries: options.maxRetries,
    signal: options.signal,
    beforeRequest: options.waitIfPaused,
    onCheckpoint: (pendingUrls) => options.onCheckpoint?.({ pendingUrls }),
    handle: processPage,
    onRetry: (error) =>
      abortableSleep(
        error instanceof PageRequestError ? retryAfterMs(error.retryAfter ?? null) : 0,
        options.signal,
        options.sleep ?? ((ms, signal) => wait(ms, undefined, { signal }))
      ),
    onFailure: async (item, error) => {
      const failure: CrawlFailure = {
        url: item.url,
        reason: error instanceof PageRequestError ? 'http_error' : 'request_error',
        message: error.message,
        retryable: !isNonRetryableError(error),
        ...(error instanceof PageRequestError ? { statusCode: error.status } : {})
      }
      failures.push(failure)
      progress.failed += 1
      progress.processed += 1
      progress.limitReached = limitReached
      await options.onError?.(failure)
      options.onProgress?.({
        ...progress,
        node: { ...item, title: item.url, status: 'failed' }
      })
    }
  })
  const completed = failures.length ? { ...progress, failures } : progress
  options.onProgress?.(completed)
  return completed
}

class PageRequestError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfter?: string | null
  ) {
    super(`页面返回 HTTP ${status}`)
  }
}

function safeNormalizeUrl(input: string): string | undefined {
  try {
    return normalizeUrl(input)
  } catch {
    return undefined
  }
}

function trailingSlashGroup(input: string): string | undefined {
  const url = new URL(input)
  if (url.pathname === '/') return undefined
  url.pathname = url.pathname.endsWith('/') ? url.pathname.slice(0, -1) : url.pathname
  return url.toString()
}
