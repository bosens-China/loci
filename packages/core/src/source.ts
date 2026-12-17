import {
  createPathExclusionMatcher,
  DOCUMENT_SOURCE_LIMITS,
  extractGithubUrlScopePath,
  normalizeScopePath,
  parseGithubRepositoryUrl,
  type ResolvedSourceDiscovery,
  type SourceKind
} from '@loci/shared'
import { crawlHttpSource, fetchHttpPage, isImmediateStaticHostname, normalizeUrl } from './crawl.js'
import { throwIfAborted } from './abort.js'
import { crawlLlmsSource, discoverLlmsEntries } from './llms.js'
import { crawlGithubSource } from './github-source.js'
import type { GithubBlockedState } from './github-limits.js'
import { isSubstantiveHttpPage, selectFetchMode } from './mode.js'
import {
  crawlOpenApiSource,
  discoverOpenApiEntries,
  hasSurvivingOpenApiDocuments
} from './openapi.js'
import { crawlRenderedSource, fetchCrawledPageWithRetry, type RenderedCrawler } from './rendered.js'
import { isUrlInScope } from './scope.js'
import { SsrfBlockedError } from './ssrf.js'
import type { CrawledPage, CrawlProgress, HttpCrawlOptions } from './types.js'

export type SourceFetchMode = 'auto' | 'http' | 'browser'

export interface SourceResolution {
  firstUrl: string
  hostname: string
  fetchMode: Exclude<SourceFetchMode, 'auto'>
  iconUrl: string | null
  discovery: ResolvedSourceDiscovery
  github?: {
    defaultBranch: string
    revision: string
  }
}

export interface SourceCrawlResult {
  progress: CrawlProgress
  resolution: SourceResolution
}

export interface SourceCrawlOptions extends Omit<HttpCrawlOptions, 'concurrency' | 'seedPage'> {
  kind?: SourceKind
  fetchMode: SourceFetchMode
  httpConcurrency?: number
  browserConcurrency?: number
  crawler?: RenderedCrawler
  /** 返回 false 表示当前环境没有浏览器能力，auto 将直接降级为 HTTP。 */
  beforeBrowserCrawl?: () => Promise<boolean | void>
  onResolved?: (resolution: SourceResolution) => Promise<void> | void
  githubArchiveLimitBytes?: number
  githubMarkdownLimitBytes?: number
  githubPreviousRevision?: string | null
  githubBlocked?: GithubBlockedState | null
}

/** 文档源抓取的通用编排；本地服务和远端 Server 只注入不同的浏览器实现。 */
export async function crawlSource(options: SourceCrawlOptions): Promise<SourceCrawlResult> {
  throwIfAborted(options.signal)
  const githubRepository = parseGithubRepositoryUrl(options.firstUrl)
  const kind = options.kind ?? (githubRepository ? 'github' : 'web')
  const scopePath = normalizeScopePath(
    options.scopePath ?? (kind === 'github' ? extractGithubUrlScopePath(options.firstUrl) : '/')
  )
  if (kind === 'github') {
    if (!githubRepository) throw new Error('GitHub 文档源必须使用公开仓库首页 URL')
    const result = await crawlGithubSource({
      repository: githubRepository,
      scopePath,
      excludePathPattern: options.excludePathPattern,
      pageLimit: options.pageLimit,
      archiveLimitBytes: options.githubArchiveLimitBytes,
      markdownLimitBytes: options.githubMarkdownLimitBytes,
      previousRevision: options.githubPreviousRevision,
      blocked: options.githubBlocked,
      fetch: options.fetch,
      signal: options.signal,
      onProgress: options.onProgress
    })
    const resolution: SourceResolution = {
      firstUrl: githubRepository.url,
      hostname: 'github.com',
      fetchMode: 'http',
      iconUrl: 'https://github.com/favicon.ico',
      discovery: 'github',
      github: { defaultBranch: result.defaultBranch, revision: result.revision }
    }
    if (!result.unchanged) {
      throwIfAborted(options.signal)
      if (options.onSnapshot) await options.onSnapshot(result.documents)
      else for (const document of result.documents) await options.onDocument(document)
    }
    throwIfAborted(options.signal)
    await options.onResolved?.(resolution)
    return { progress: result.progress, resolution }
  }

  reportDiscoveryStage(options, '正在检查 llms.txt 文档清单')
  const llmsDiscoveryLimit =
    (options.excludePathPattern ? DOCUMENT_SOURCE_LIMITS.pageLimit.max : options.pageLimit) + 1
  const discoveredLlms = await discoverLlmsEntries(
    options.firstUrl,
    options.hostname,
    scopePath,
    llmsDiscoveryLimit,
    { fetchImpl: options.fetch, lookup: options.lookup, signal: options.signal }
  )
  const llmsEntries = filterExcludedEntries(discoveredLlms, options.excludePathPattern)
  if (llmsEntries.length) {
    const resolution: SourceResolution = {
      firstUrl: options.firstUrl,
      hostname: options.hostname,
      fetchMode: 'http',
      iconUrl: new URL('/favicon.ico', options.firstUrl).toString(),
      discovery: 'llms'
    }
    await options.onResolved?.(resolution)
    const progress = await crawlLlmsSource(
      toCrawlOptions(options, resolution, {
        concurrency: options.httpConcurrency ?? 9,
        firstNodeId: options.firstNodeId ?? options.firstUrl
      }),
      llmsEntries
    )
    return { progress, resolution }
  }

  if (!isImmediateStaticHostname(options.hostname)) {
    reportDiscoveryStage(options, '正在查找 OpenAPI 规范')
    const openApiEntries = await discoverOpenApiEntries(options.firstUrl, options.hostname, {
      fetchImpl: options.fetch,
      lookup: options.lookup,
      signal: options.signal
    })
    if (
      hasSurvivingOpenApiDocuments(openApiEntries, options.firstUrl, options.excludePathPattern)
    ) {
      const resolution: SourceResolution = {
        firstUrl: options.firstUrl,
        hostname: options.hostname,
        fetchMode: 'http',
        iconUrl: new URL('/favicon.ico', options.firstUrl).toString(),
        discovery: 'openapi'
      }
      await options.onResolved?.(resolution)
      const progress = await crawlOpenApiSource(
        toCrawlOptions(options, resolution, {
          concurrency: options.httpConcurrency ?? 9,
          firstNodeId: options.firstNodeId ?? options.firstUrl
        }),
        openApiEntries
      )
      return { progress, resolution }
    }
  }

  reportDiscoveryStage(options, '正在检测页面抓取方式')
  const selected = await probeSourcePage(options)
  throwIfAborted(options.signal)
  const isExcluded = createPathExclusionMatcher(options.excludePathPattern)
  const candidateFirstUrl = safeNormalizeUrl(selected.firstPage.url)
  const redirectInScope =
    candidateFirstUrl !== undefined &&
    isUrlInScope(candidateFirstUrl, options.hostname, scopePath) &&
    !isExcluded?.(candidateFirstUrl)
  const firstUrl = redirectInScope ? candidateFirstUrl : normalizeUrl(options.firstUrl)
  const resolution: SourceResolution = {
    firstUrl,
    hostname: options.hostname,
    fetchMode: selected.fetchMode,
    iconUrl: redirectInScope ? (selected.firstPage.page?.iconUrl ?? null) : null,
    discovery: 'pages'
  }
  await options.onResolved?.(resolution)
  const crawlOptions = toCrawlOptions(options, resolution, {
    concurrency:
      selected.fetchMode === 'http'
        ? (options.httpConcurrency ?? 9)
        : (options.browserConcurrency ?? 5),
    firstNodeId: options.firstNodeId ?? options.firstUrl,
    seedPage: selected.firstPage
  })
  const progress =
    selected.fetchMode === 'http'
      ? await crawlHttpSource(crawlOptions)
      : await crawlRenderedSource({
          ...crawlOptions,
          crawler: requireCrawler(options),
          maxRetries: options.maxRetries
        })
  return { progress, resolution }
}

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
    browserResult = { status: 'rejected', reason: error }
  }
  throwIfAborted(options.signal)
  return selectAutoResult(httpResult, browserResult, options)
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
  if (!normalized) return false
  if (!isUrlInScope(normalized, options.hostname, options.scopePath ?? '/')) return false
  return !(createPathExclusionMatcher(options.excludePathPattern)?.(normalized) ?? false)
}

function safeNormalizeUrl(input: string): string | undefined {
  try {
    return normalizeUrl(input)
  } catch {
    return undefined
  }
}

function failureMessage(result: PromiseSettledResult<CrawledPage>): string {
  if (result.status === 'fulfilled') {
    return result.value.errorMessage ?? `页面返回 HTTP ${result.value.status}`
  }
  return result.reason instanceof Error ? result.reason.message : '请求失败'
}

function fetchBrowserEntry(options: SourceCrawlOptions): Promise<CrawledPage> {
  return fetchCrawledPageWithRetry(
    requireCrawler(options),
    options.firstUrl,
    { hostname: options.hostname, scopePath: options.scopePath },
    {
      maxRetries: options.maxRetries,
      sleep: options.sleep,
      signal: options.signal
    }
  )
}

function requireCrawler(options: SourceCrawlOptions): RenderedCrawler {
  if (!options.crawler) throw new Error('当前环境没有可用的浏览器抓取器')
  return options.crawler
}

function toCrawlOptions(
  options: SourceCrawlOptions,
  resolution: SourceResolution,
  overrides: Pick<HttpCrawlOptions, 'concurrency' | 'firstNodeId'> &
    Partial<Pick<HttpCrawlOptions, 'seedPage'>>
): HttpCrawlOptions {
  return {
    firstUrl: resolution.firstUrl,
    firstNodeId: overrides.firstNodeId,
    hostname: resolution.hostname,
    scopePath: options.scopePath,
    pageLimit: options.pageLimit,
    initialUrls: options.initialUrls,
    excludePathPattern: options.excludePathPattern,
    seedPage: overrides.seedPage,
    concurrency: overrides.concurrency,
    fetch: options.fetch,
    lookup: options.lookup,
    sleep: options.sleep,
    maxRetries: options.maxRetries,
    signal: options.signal,
    waitIfPaused: options.waitIfPaused,
    onCheckpoint: options.onCheckpoint,
    onDocument: options.onDocument,
    onSnapshot: options.onSnapshot,
    onDuplicate: options.onDuplicate,
    onError: options.onError,
    onProgress: options.onProgress
  }
}

function filterExcludedEntries<T extends { url: string }>(
  entries: readonly T[],
  pattern?: string | null
): T[] {
  const isExcluded = createPathExclusionMatcher(pattern)
  return isExcluded ? entries.filter((entry) => !isExcluded(entry.url)) : [...entries]
}

/** 探测阶段尚不知道总文档数，使用 queued=0 表达不确定进度。 */
function reportDiscoveryStage(options: SourceCrawlOptions, title: string): void {
  options.onProgress?.({
    queued: 0,
    processed: 0,
    succeeded: 0,
    failed: 0,
    limitReached: false,
    node: {
      id: options.firstNodeId ?? options.firstUrl,
      url: options.firstUrl,
      title,
      status: 'running'
    }
  })
}
