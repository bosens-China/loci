import { createPathExclusionMatcher } from '@loci/shared'
import { executeCrawlTasks } from './crawl-executor.js'
import { fetchHttpPage, getHostname, isNonRetryableError, normalizeUrl } from './crawl.js'
import { fetchCrawledPageWithRetry, type RenderedCrawler } from './rendered.js'
import { probeSourcePage, type SourceFetchMode } from './source.js'
import type {
  CrawledDocument,
  CrawledPage,
  CrawlFailure,
  CrawlProgress,
  FetchOptions
} from './types.js'

export type ExplicitPageStatus = 'fetched' | 'missing' | 'failed'

export interface ExplicitPageResult {
  url: string
  status: ExplicitPageStatus
  document?: CrawledDocument
  failure?: CrawlFailure
}

export interface ExplicitPagesResult {
  fetchMode: Exclude<SourceFetchMode, 'auto'>
  iconUrl: string | null
  items: ExplicitPageResult[]
}

export interface ExplicitPagesOptions extends FetchOptions {
  urls: readonly string[]
  hostname: string
  excludePathPattern?: string | null
  fetchMode: SourceFetchMode
  concurrency: number
  crawler?: RenderedCrawler
  beforeBrowserCrawl?: () => Promise<boolean | void>
  waitIfPaused?: () => Promise<void>
  onProgress?: (progress: CrawlProgress) => void
}

export interface ExplicitPageUrlCheck {
  url: string
  error?: string
}

/** 精确读取指定页面；不会发现 Sitemap，也不会跟随页面内链接。 */
export async function fetchExplicitPages(
  options: ExplicitPagesOptions
): Promise<ExplicitPagesResult> {
  const urls = validateExplicitPageUrls(options)
  if (!urls.length) throw new Error('至少需要一个指定页面 URL')
  const selected = await selectModeAndFirstPage(options, urls[0]!)
  const results = new Array<ExplicitPageResult>(urls.length)
  let iconUrl = selected.firstPage?.page?.iconUrl ?? null
  let processed = 0
  let succeeded = 0
  let failed = 0
  const failures: CrawlFailure[] = []

  const report = (item: ExplicitPageResult): void => {
    processed += 1
    if (item.status === 'fetched') succeeded += 1
    else failed += 1
    if (item.failure) failures.push(item.failure)
    options.onProgress?.({
      queued: urls.length,
      processed,
      succeeded,
      failed,
      limitReached: false,
      ...(failures.length ? { failures: [...failures] } : {}),
      node: {
        id: item.url,
        url: item.url,
        title: item.document?.title ?? item.url,
        status: item.status === 'fetched' ? 'success' : 'failed'
      }
    })
  }

  const fail = (url: string, error: Error): ExplicitPageResult => ({
    url,
    status: 'failed',
    failure: {
      url,
      reason: 'request_error',
      message: error.message,
      retryable: !isNonRetryableError(error)
    }
  })
  await executeCrawlTasks({
    tasks: urls.map((url, index) => ({ url, index })),
    concurrency: options.concurrency,
    maxRetries: 0,
    signal: options.signal,
    beforeRequest: options.waitIfPaused,
    handle: async ({ url, index }) => {
      const page =
        index === 0 && selected.firstPage
          ? selected.firstPage
          : await fetchPage(options, url, selected.fetchMode)
      iconUrl ??= page.page?.iconUrl ?? null
      const item = toExplicitResult(url, page, selected.fetchMode, options)
      results[index] = item
      report(item)
    },
    onFailure: async ({ url, index }, error) => {
      const item = fail(url, error)
      results[index] = item
      report(item)
    }
  })
  return {
    fetchMode: selected.fetchMode,
    iconUrl,
    items: results
  }
}

export function validateExplicitPageUrls(options: {
  urls: readonly string[]
  hostname: string
  excludePathPattern?: string | null
}): string[] {
  const checked = classifyExplicitPageUrls(options)
  const invalid = checked.find((item) => item.error)
  if (invalid?.error) throw new Error(invalid.error)
  return checked.map((item) => item.url)
}

export function classifyExplicitPageUrls(options: {
  urls: readonly string[]
  hostname: string
  excludePathPattern?: string | null
}): ExplicitPageUrlCheck[] {
  const isExcluded = createPathExclusionMatcher(options.excludePathPattern)
  const checked: ExplicitPageUrlCheck[] = []
  const seen = new Set<string>()
  for (const input of options.urls) {
    let url: string
    try {
      url = normalizeUrl(input)
    } catch {
      checked.push({ url: input, error: `指定页面 URL 无效：${input}` })
      continue
    }
    if (seen.has(url)) continue
    seen.add(url)
    if (getHostname(url) !== options.hostname) {
      checked.push({ url, error: `指定页面必须属于 ${options.hostname}：${url}` })
    } else if (isExcluded?.(url)) {
      checked.push({ url, error: `指定页面命中了排除路径：${url}` })
    } else {
      checked.push({ url })
    }
  }
  return checked
}

async function selectModeAndFirstPage(options: ExplicitPagesOptions, firstUrl: string) {
  if (options.fetchMode !== 'auto') {
    if (options.fetchMode === 'browser') await options.beforeBrowserCrawl?.()
    return { fetchMode: options.fetchMode, firstPage: undefined }
  }
  return probeSourcePage({
    firstUrl,
    hostname: options.hostname,
    excludePathPattern: options.excludePathPattern,
    pageLimit: 1,
    fetchMode: options.fetchMode,
    crawler: options.crawler,
    beforeBrowserCrawl: options.beforeBrowserCrawl,
    fetch: options.fetchImpl,
    lookup: options.lookup,
    maxRetries: options.maxRetries,
    sleep: options.sleep,
    signal: options.signal,
    onDocument: () => undefined
  })
}

function fetchPage(
  options: ExplicitPagesOptions,
  url: string,
  mode: Exclude<SourceFetchMode, 'auto'>
): Promise<CrawledPage> {
  if (mode === 'http') {
    return fetchHttpPage(url, {
      fetchImpl: options.fetchImpl,
      lookup: options.lookup,
      originHostname: options.hostname,
      maxRetries: options.maxRetries,
      sleep: options.sleep,
      signal: options.signal
    })
  }
  if (!options.crawler) throw new Error('当前环境没有可用的浏览器抓取器')
  return fetchCrawledPageWithRetry(options.crawler, url, { hostname: options.hostname }, options)
}

function toExplicitResult(
  requestedUrl: string,
  result: CrawledPage,
  fetchMode: CrawledDocument['fetchMode'],
  options: Pick<ExplicitPagesOptions, 'hostname' | 'excludePathPattern'>
): ExplicitPageResult {
  let finalUrl: string | undefined
  try {
    finalUrl = normalizeUrl(result.url)
  } catch {
    finalUrl = undefined
  }
  if (
    !finalUrl ||
    getHostname(finalUrl) !== options.hostname ||
    createPathExclusionMatcher(options.excludePathPattern)?.(finalUrl)
  ) {
    return {
      url: requestedUrl,
      status: 'failed',
      failure: {
        url: requestedUrl,
        reason: 'out_of_scope_redirect',
        message: result.errorMessage ?? '页面跳转到了不允许的地址',
        retryable: false,
        redirectUrl: finalUrl ?? result.url
      }
    }
  }
  if (result.status === 404 || result.status === 410) {
    return {
      url: requestedUrl,
      status: 'missing',
      failure: {
        url: requestedUrl,
        reason: 'not_found',
        message: `页面返回 HTTP ${result.status}`,
        retryable: false,
        statusCode: result.status
      }
    }
  }
  if (!result.page || result.status < 200 || result.status >= 300) {
    return {
      url: requestedUrl,
      status: 'failed',
      failure: {
        url: requestedUrl,
        reason: result.nonRetryable && result.status === 0 ? 'request_error' : 'http_error',
        message:
          result.errorMessage ??
          (result.status ? `页面返回 HTTP ${result.status}` : '页面未返回可解析内容'),
        retryable:
          !result.nonRetryable &&
          (result.status === 408 || result.status === 429 || result.status >= 500),
        ...(result.status ? { statusCode: result.status } : {})
      }
    }
  }
  return {
    url: requestedUrl,
    status: 'fetched',
    document: {
      url: requestedUrl,
      title: result.page.title,
      language: result.page.language,
      markdown: result.page.markdown,
      crawledAt: new Date().toISOString(),
      fetchMode
    }
  }
}
