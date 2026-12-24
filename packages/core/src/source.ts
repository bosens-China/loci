import {
  cleanAutoSourceTitle,
  createPathExclusionMatcher,
  decodePathname,
  DOCUMENT_SOURCE_LIMITS,
  extractGithubUrlScopePath,
  extractWebUrlScopePath,
  isPathIncluded,
  normalizeIncludePaths,
  normalizeScopePath,
  parseGithubRepositoryUrl,
  type ResolvedSourceDiscovery,
  type SourceKind
} from '@loci/shared'
import { crawlHttpSource, isImmediateStaticHostname, normalizeUrl } from './crawl.js'
import { throwIfAborted } from './abort.js'
import { crawlLlmsSource, discoverLlmsManifest } from './llms.js'
import { crawlGithubSource } from './github-source.js'
import type { GithubBlockedState } from './github-limits.js'
import {
  crawlOpenApiSource,
  discoverOpenApiEntries,
  hasSurvivingOpenApiDocuments,
  looksLikeOpenApiDocumentationUrl,
  resolveOpenApiTitle
} from './openapi.js'
import { crawlRenderedSource, type RenderedCrawler } from './rendered.js'
import { isUrlInScope } from './scope.js'
import { probeSourcePage, safeNormalizeUrl, tryReadLlmsFallbackTitle } from './source-probe.js'
import type { CrawlProgress, HttpCrawlOptions } from './types.js'

export { probeSourcePage } from './source-probe.js'

export type SourceFetchMode = 'auto' | 'http' | 'browser'

export interface SourceResolution {
  firstUrl: string
  hostname: string
  fetchMode: Exclude<SourceFetchMode, 'auto'>
  iconUrl: string | null
  discovery: ResolvedSourceDiscovery
  title?: string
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
  const derivedWebScopePath = extractWebUrlScopePath(options.firstUrl)
  const scopePath = normalizeScopePath(
    options.scopePath ??
      (kind === 'github' ? extractGithubUrlScopePath(options.firstUrl) : derivedWebScopePath)
  )
  const includePaths = normalizeIncludePaths(options.includePaths)
  if (kind === 'github') {
    if (!githubRepository) throw new Error('GitHub 文档源必须使用公开仓库首页 URL')
    const result = await crawlGithubSource({
      repository: githubRepository,
      scopePath,
      includePaths,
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
      ...(result.title ? { title: result.title } : {}),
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
    (options.excludePathPattern || includePaths?.length
      ? DOCUMENT_SOURCE_LIMITS.pageLimit.max
      : options.pageLimit) + 1
  const discoveredLlms = await discoverLlmsManifest(
    options.firstUrl,
    options.hostname,
    scopePath,
    llmsDiscoveryLimit,
    { fetchImpl: options.fetch, lookup: options.lookup, signal: options.signal }
  )
  const llmsEntries = filterIncludedEntries(
    filterExcludedEntries(discoveredLlms.entries, options.excludePathPattern),
    includePaths
  )
  if (llmsEntries.length) {
    const rawLlmsTitle = discoveredLlms.title ?? (await tryReadLlmsFallbackTitle(options))
    const cleanedLlmsTitle = rawLlmsTitle ? cleanAutoSourceTitle(rawLlmsTitle) : ''
    const title =
      cleanedLlmsTitle && cleanedLlmsTitle.toLowerCase() !== options.hostname.toLowerCase()
        ? cleanedLlmsTitle
        : undefined
    const resolution: SourceResolution = {
      firstUrl: options.firstUrl,
      hostname: options.hostname,
      fetchMode: 'http',
      iconUrl: new URL('/favicon.ico', options.firstUrl).toString(),
      discovery: 'llms',
      ...(title ? { title } : {})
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
    const openApiCandidateScope =
      scopePath === derivedWebScopePath && looksLikeOpenApiDocumentationUrl(options.firstUrl)
        ? '/'
        : scopePath
    const effectiveOpenApiScope = hasSurvivingOpenApiDocuments(
      openApiEntries,
      options.firstUrl,
      options.excludePathPattern,
      { scopePath: openApiCandidateScope, includePaths }
    )
      ? openApiCandidateScope
      : null
    if (effectiveOpenApiScope !== null) {
      const rawTitle = resolveOpenApiTitle(openApiEntries)
      const cleanedTitle = rawTitle ? cleanAutoSourceTitle(rawTitle) : ''
      const title = cleanedTitle || undefined
      const resolution: SourceResolution = {
        firstUrl: options.firstUrl,
        hostname: options.hostname,
        fetchMode: 'http',
        iconUrl: new URL('/favicon.ico', options.firstUrl).toString(),
        discovery: 'openapi',
        ...(title ? { title } : {})
      }
      await options.onResolved?.(resolution)
      const progress = await crawlOpenApiSource(
        toCrawlOptions({ ...options, scopePath: effectiveOpenApiScope }, resolution, {
          concurrency: options.httpConcurrency ?? 9,
          firstNodeId: options.firstNodeId ?? options.firstUrl
        }),
        openApiEntries
      )
      return { progress, resolution }
    }
  }

  reportDiscoveryStage(options, '正在检测页面抓取方式')
  const selected = await probeSourcePage({ ...options, scopePath })
  throwIfAborted(options.signal)
  const isExcluded = createPathExclusionMatcher(options.excludePathPattern)
  const candidateFirstUrl = safeNormalizeUrl(selected.firstPage.url)
  const redirectInScope =
    candidateFirstUrl !== undefined &&
    isUrlInScope(candidateFirstUrl, options.hostname, scopePath) &&
    !isExcluded?.(candidateFirstUrl)
  const firstUrl = redirectInScope ? candidateFirstUrl : normalizeUrl(options.firstUrl)
  const rawPageTitle = selected.firstPage.page?.title?.trim() ?? ''
  const cleanedPageTitle = rawPageTitle ? cleanAutoSourceTitle(rawPageTitle) : ''
  const meaningfulTitle =
    cleanedPageTitle && cleanedPageTitle.toLowerCase() !== options.hostname.toLowerCase()
      ? cleanedPageTitle
      : undefined
  const resolution: SourceResolution = {
    firstUrl,
    hostname: options.hostname,
    fetchMode: selected.fetchMode,
    iconUrl: redirectInScope ? (selected.firstPage.page?.iconUrl ?? null) : null,
    discovery: 'pages',
    ...(meaningfulTitle ? { title: meaningfulTitle } : {})
  }
  await options.onResolved?.(resolution)
  const crawlOptions = toCrawlOptions({ ...options, scopePath }, resolution, {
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
    includePaths: options.includePaths,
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

function filterIncludedEntries<T extends { url: string }>(
  entries: readonly T[],
  includePaths?: readonly string[] | null
): T[] {
  if (!includePaths?.length) return [...entries]
  return entries.filter((entry) => {
    try {
      return isPathIncluded(decodePathname(new URL(entry.url).pathname), includePaths)
    } catch {
      return false
    }
  })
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
