import {
  DOCUMENT_SOURCE_LIMITS,
  createPathExclusionMatcher,
  extractGithubUrlScopePath,
  parseGithubRepositoryUrl,
  type SourceEstimateKind,
  type SourceInspection,
  type SourceInspectionDiscovery,
  type SourcePathGroup
} from '@loci/shared'
import { throwIfAborted } from './abort.js'
import { readGithubRepositoryMetadata, readGithubRepositoryTree } from './github-download.js'
import { fetchHttpPage } from './http-page.js'
import { discoverLlmsEntries } from './llms.js'
import { discoverOpenApiEntries, toOpenApiLogicalUrl } from './openapi.js'
import { createOpenApiDocumentProjection } from './openapi-documents.js'
import { discoverSitemapUrls } from './sitemap.js'
import {
  isRepoPathInScope,
  isUrlInScope,
  normalizeScopePath,
  toGithubLogicalPathUrl
} from './scope.js'
import { getHostname, normalizeUrl } from './url.js'

export type {
  SourceEstimateKind,
  SourceInspection,
  SourceInspectionDiscovery,
  SourcePathGroup
} from '@loci/shared'

export interface InspectSourceOptions {
  url: string
  scopePath?: string
  excludePathPattern?: string | null
  fetch?: typeof fetch
  signal?: AbortSignal
}

/**
 * 只读取轻量清单、仓库文件树或单页入口链接，给调用方提供抓取规划依据；
 * 与 crawlSource 遵循一致的目录范围、排除回退与 OpenAPI 派生篇数口径。
 */
export async function inspectSource(options: InspectSourceOptions): Promise<SourceInspection> {
  const hardPageLimit = DOCUMENT_SOURCE_LIMITS.pageLimit.max
  const fetchImpl = options.fetch ?? fetch
  const isExcluded = createPathExclusionMatcher(options.excludePathPattern)
  const repository = parseGithubRepositoryUrl(options.url)
  if (repository) {
    const scopePath = normalizeScopePath(
      options.scopePath ?? extractGithubUrlScopePath(options.url)
    )
    const metadata = await readGithubRepositoryMetadata(repository, fetchImpl, options.signal)
    let tree = null
    try {
      tree = await readGithubRepositoryTree(
        repository,
        metadata.revision,
        fetchImpl,
        options.signal
      )
    } catch {
      throwIfAborted(options.signal)
      tree = null
    }
    if (!tree || tree.truncated) {
      return {
        url: repository.url,
        hostname: 'github.com',
        kind: 'github',
        scopePath,
        discovery: 'github',
        estimateKind: 'unknown',
        estimatedPages: null,
        discoveredPages: 0,
        excludedPages: 0,
        exceedsHardLimit: false,
        hardPageLimit,
        pathGroups: [],
        githubDefaultBranch: metadata.defaultBranch,
        githubRevision: metadata.revision
      }
    }
    const candidates = tree.markdownPaths
      .filter((path) => isRepoPathInScope(path, scopePath))
      .map(toGithubLogicalPathUrl)
    const exceedsHardLimit = candidates.length > hardPageLimit
    const visible = candidates.slice(0, hardPageLimit + 1)
    const excludedPages = isExcluded ? visible.filter(isExcluded).length : 0
    return {
      url: repository.url,
      hostname: 'github.com',
      kind: 'github',
      scopePath,
      discovery: 'github',
      estimateKind: exceedsHardLimit ? 'lower_bound' : 'exact',
      estimatedPages: visible.length - excludedPages,
      discoveredPages: visible.length,
      excludedPages,
      exceedsHardLimit,
      hardPageLimit,
      pathGroups: groupPaths(visible, scopePath),
      githubDefaultBranch: metadata.defaultBranch,
      githubRevision: metadata.revision
    }
  }

  const url = normalizeUrl(options.url)
  const hostname = getHostname(url)
  const scopePath = normalizeScopePath(options.scopePath ?? '/')

  const llms = await discoverLlmsEntries(url, hostname, scopePath, hardPageLimit + 1, {
    fetchImpl,
    signal: options.signal
  })
  const llmsUrls = llms.map(itemUrl)
  if (hasUnexcludedCandidates(llmsUrls, isExcluded)) {
    return inspectCandidates(isExcluded, url, hostname, scopePath, 'llms', llmsUrls)
  }

  const openapi = await discoverOpenApiEntries(url, hostname, {
    fetchImpl,
    signal: options.signal
  })
  const openApiSpecs = isExcluded ? openapi.filter((entry) => !isExcluded(entry.url)) : openapi
  if (openApiSpecs.length) {
    const projectedUrls: string[] = []
    for (const doc of createOpenApiDocumentProjection(openApiSpecs).documents) {
      projectedUrls.push(toOpenApiLogicalUrl(url, doc.relativePath))
      if (projectedUrls.length > hardPageLimit) break
    }
    if (hasUnexcludedCandidates(projectedUrls, isExcluded)) {
      return inspectCandidates(isExcluded, url, hostname, scopePath, 'openapi', projectedUrls)
    }
  }

  const sitemap = await discoverSitemapUrls(
    url,
    hostname,
    hardPageLimit,
    { fetchImpl, signal: options.signal },
    scopePath
  )
  if (hasUnexcludedCandidates(sitemap, isExcluded)) {
    return inspectCandidates(isExcluded, url, hostname, scopePath, 'sitemap', sitemap)
  }

  // 轻量清单均缺失时，退回到单次入口 HTTP 抓取，提取范围内的站内链接作为目录结构下界提示。
  const entryPageCandidates = await discoverEntryPageLinks(
    url,
    hostname,
    scopePath,
    fetchImpl,
    options.signal
  )
  if (hasUnexcludedCandidates(entryPageCandidates, isExcluded)) {
    return inspectCandidates(
      isExcluded,
      url,
      hostname,
      scopePath,
      'pages',
      entryPageCandidates,
      'lower_bound'
    )
  }

  return {
    url,
    hostname,
    kind: 'web',
    scopePath,
    discovery: 'unknown',
    estimateKind: 'unknown',
    estimatedPages: null,
    discoveredPages: 0,
    excludedPages: 0,
    exceedsHardLimit: false,
    hardPageLimit,
    pathGroups: []
  }
}

async function discoverEntryPageLinks(
  url: string,
  hostname: string,
  scopePath: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal
): Promise<string[]> {
  try {
    const entry = await fetchHttpPage(url, {
      fetchImpl,
      originHostname: hostname,
      maxRetries: 0,
      signal
    })
    throwIfAborted(signal)
    if (entry.status < 200 || entry.status >= 300 || !entry.page) return []
    const resolvedUrl = safeNormalizeUrl(entry.url)
    if (!resolvedUrl || !isUrlInScope(resolvedUrl, hostname, scopePath)) return []
    const inScopeLinks = new Set<string>()
    for (const link of entry.page.links) {
      const normalized = safeNormalizeUrl(link)
      if (normalized && isUrlInScope(normalized, hostname, scopePath)) {
        inScopeLinks.add(normalized)
      }
    }
    if (!inScopeLinks.size) return []
    return [...new Set([resolvedUrl, ...inScopeLinks])]
  } catch {
    throwIfAborted(signal)
    return []
  }
}

function hasUnexcludedCandidates(
  candidates: readonly string[],
  isExcluded?: (url: string) => boolean
): boolean {
  if (!candidates.length) return false
  return isExcluded ? candidates.some((candidate) => !isExcluded(candidate)) : true
}

function inspectCandidates(
  isExcluded: ((url: string) => boolean) | undefined,
  url: string,
  hostname: string,
  scopePath: string,
  discovery: Exclude<SourceInspectionDiscovery, 'github' | 'unknown'>,
  candidates: string[],
  forcedEstimateKind?: SourceEstimateKind
): SourceInspection {
  const hardPageLimit = DOCUMENT_SOURCE_LIMITS.pageLimit.max
  const exceedsHardLimit = candidates.length > hardPageLimit
  const visible = candidates.slice(0, hardPageLimit + 1)
  const excludedPages = isExcluded ? visible.filter(isExcluded).length : 0
  const groupScope = discovery === 'openapi' ? '/' : scopePath
  return {
    url,
    hostname,
    kind: 'web',
    scopePath,
    discovery,
    estimateKind: forcedEstimateKind ?? (exceedsHardLimit ? 'lower_bound' : 'exact'),
    estimatedPages: visible.length - excludedPages,
    discoveredPages: visible.length,
    excludedPages,
    exceedsHardLimit,
    hardPageLimit,
    pathGroups: groupPaths(visible, groupScope)
  }
}

function safeNormalizeUrl(input: string): string | undefined {
  try {
    return normalizeUrl(input)
  } catch {
    return undefined
  }
}

function itemUrl(item: { url: string }): string {
  return item.url
}

/** 只返回当前范围的下一层路径；调用方可带更窄 scope 再检查下一层。 */
function groupPaths(urls: readonly string[], scopePath: string): SourcePathGroup[] {
  const scopeSegments = segments(scopePath)
  const counts = new Map<string, number>()
  for (const input of urls) {
    const pathSegments = segments(new URL(input).pathname)
    const length = Math.min(pathSegments.length, scopeSegments.length + 1)
    const path = length ? `/${pathSegments.slice(0, length).join('/')}` : '/'
    counts.set(path, (counts.get(path) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([path, pages]) => ({ path, pages }))
    .sort((left, right) => right.pages - left.pages || left.path.localeCompare(right.path))
    .slice(0, 25)
}

function segments(pathname: string): string[] {
  return pathname
    .split('/')
    .filter(Boolean)
    .map((segment) => {
      try {
        return decodeURIComponent(segment)
      } catch {
        return segment
      }
    })
}
