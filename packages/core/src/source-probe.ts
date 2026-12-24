import { createPathExclusionMatcher } from '@loci/shared'
import { throwIfAborted } from './abort.js'
import { fetchHttpPage, normalizeUrl } from './crawl.js'
import { isSubstantiveHttpPage, selectFetchMode } from './mode.js'
import { fetchCrawledPageWithRetry } from './rendered.js'
import { isUrlInScope } from './scope.js'
import { SsrfBlockedError } from './ssrf.js'
import type { SourceCrawlOptions, SourceResolution } from './source.js'
import type { CrawledPage } from './types.js'

/** 只探测一个页面的抓取方式；auto 优先走 HTTP，仅在空壳/失败时按需唤醒浏览器。 */
export async function probeSourcePage(options: SourceCrawlOptions): Promise<{
  fetchMode: SourceResolution['fetchMode']
  firstPage: CrawledPage
}> {
  if (options.fetchMode === 'browser') {
    await options.beforeBrowserCrawl?.()
    return {
      fetchMode: 'browser',
      firstPage: await fetchBrowserEntry(options)
    }
  }
  if (options.fetchMode === 'http' || !options.crawler) {
    return {
      fetchMode: 'http',
      firstPage: await fetchHttpEntry(options)
    }
  }

  let httpResult: PromiseSettledResult<CrawledPage>
  try {
    httpResult = { status: 'fulfilled', value: await fetchHttpEntry(options) }
  } catch (error) {
    throwIfAborted(options.signal)
    if (error instanceof SsrfBlockedError) throw error
    httpResult = { status: 'rejected', reason: error }
  }
  throwIfAborted(options.signal)

  if (
    httpResult.status === 'fulfilled' &&
    isEntryPageUsable(httpResult.value, options) &&
    httpResult.value.page &&
    isSubstantiveHttpPage(httpResult.value.page)
  ) {
    return { fetchMode: 'http', firstPage: httpResult.value }
  }

  const browserReady = await options.beforeBrowserCrawl?.()
  throwIfAborted(options.signal)
  if (browserReady === false) {
    if (httpResult.status === 'fulfilled') {
      return { fetchMode: 'http', firstPage: httpResult.value }
    }
    throw httpResult.reason
  }

  let browserResult: PromiseSettledResult<CrawledPage>
  try {
    browserResult = { status: 'fulfilled', value: await fetchBrowserEntry(options) }
  } catch (error) {
    throwIfAborted(options.signal)
    if (error instanceof SsrfBlockedError) throw error
    browserResult = { status: 'rejected', reason: error }
  }
  throwIfAborted(options.signal)
  return selectAutoResult(httpResult, browserResult, options)
}

export async function tryReadLlmsFallbackTitle(
  options: SourceCrawlOptions
): Promise<string | undefined> {
  try {
    const entry = await fetchHttpPage(options.firstUrl, {
      fetchImpl: options.fetch,
      lookup: options.lookup,
      originHostname: options.hostname,
      maxRetries: 0,
      signal: options.signal
    })
    throwIfAborted(options.signal)
    if (entry.status < 200 || entry.status >= 300 || !entry.page) return undefined
    return entry.page.title.trim() || undefined
  } catch (error) {
    throwIfAborted(options.signal)
    if (error instanceof SsrfBlockedError) throw error
    return undefined
  }
}

export function safeNormalizeUrl(input: string): string | undefined {
  try {
    return normalizeUrl(input)
  } catch {
    return undefined
  }
}

function fetchHttpEntry(options: SourceCrawlOptions): Promise<CrawledPage> {
  return fetchHttpPage(options.firstUrl, {
    fetchImpl: options.fetch,
    lookup: options.lookup,
    originHostname: options.hostname,
    maxRetries: options.maxRetries,
    sleep: options.sleep,
    signal: options.signal
  })
}

function selectAutoResult(
  httpResult: PromiseSettledResult<CrawledPage>,
  browserResult: PromiseSettledResult<CrawledPage>,
  options: Pick<SourceCrawlOptions, 'hostname' | 'scopePath' | 'excludePathPattern'>
): { fetchMode: SourceResolution['fetchMode']; firstPage: CrawledPage } {
  const httpPage = httpResult.status === 'fulfilled' ? httpResult.value : undefined
  const browserPage = browserResult.status === 'fulfilled' ? browserResult.value : undefined
  const httpUsable = isEntryPageUsable(httpPage, options)
  const browserUsable = isEntryPageUsable(browserPage, options)
  if (httpUsable && browserUsable && httpPage?.page && browserPage?.page) {
    const fetchMode = selectFetchMode(httpPage.page, browserPage.page)
    return { fetchMode, firstPage: fetchMode === 'http' ? httpPage : browserPage }
  }
  if (httpUsable && httpPage) return { fetchMode: 'http', firstPage: httpPage }
  if (browserUsable && browserPage) return { fetchMode: 'browser', firstPage: browserPage }
  if (httpPage) return { fetchMode: 'http', firstPage: httpPage }
  if (browserPage) return { fetchMode: 'browser', firstPage: browserPage }
  throw new Error(
    `第一个页面的 HTTP 与浏览器抓取均失败：HTTP：${failureMessage(httpResult)}；浏览器：${failureMessage(browserResult)}`
  )
}

function isEntryPageUsable(
  candidate: CrawledPage | undefined,
  options: Pick<SourceCrawlOptions, 'hostname' | 'scopePath' | 'excludePathPattern'>
): boolean {
  if (!candidate?.page || candidate.status < 200 || candidate.status >= 300) return false
  const normalized = safeNormalizeUrl(candidate.url)
  if (!normalized || !isUrlInScope(normalized, options.hostname, options.scopePath ?? '/'))
    return false
  return !(createPathExclusionMatcher(options.excludePathPattern)?.(normalized) ?? false)
}

function failureMessage(result: PromiseSettledResult<CrawledPage>): string {
  if (result.status === 'fulfilled')
    return result.value.errorMessage ?? `页面返回 HTTP ${result.value.status}`
  return result.reason instanceof Error ? result.reason.message : '请求失败'
}

function fetchBrowserEntry(options: SourceCrawlOptions): Promise<CrawledPage> {
  if (!options.crawler) throw new Error('当前环境没有可用的浏览器抓取器')
  return fetchCrawledPageWithRetry(
    options.crawler,
    options.firstUrl,
    { hostname: options.hostname, scopePath: options.scopePath },
    { maxRetries: options.maxRetries, sleep: options.sleep, signal: options.signal }
  )
}
