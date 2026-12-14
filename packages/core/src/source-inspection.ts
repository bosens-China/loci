import {
  DOCUMENT_SOURCE_LIMITS,
  createPathExclusionMatcher,
  parseGithubRepositoryUrl,
  type SourceInspection,
  type SourceInspectionDiscovery,
  type SourcePathGroup
} from '@loci/shared'
import { readGithubRepositoryMetadata } from './github-download.js'
import { discoverLlmsEntries } from './llms.js'
import { discoverOpenApiEntries, toOpenApiLogicalUrl } from './openapi.js'
import { createOpenApiDocumentProjection } from './openapi-documents.js'
import { discoverSitemapUrls } from './sitemap.js'
import { normalizeScopePath } from './scope.js'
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
 * 只读取轻量清单和仓库元数据，给调用方提供抓取规划依据；
 * 与 crawlSource 遵循一致的排除回退与 OpenAPI 派生篇数口径。
 */
export async function inspectSource(options: InspectSourceOptions): Promise<SourceInspection> {
  const hardPageLimit = DOCUMENT_SOURCE_LIMITS.pageLimit.max
  const repository = parseGithubRepositoryUrl(options.url)
  if (repository) {
    const metadata = await readGithubRepositoryMetadata(
      repository,
      options.fetch ?? fetch,
      options.signal
    )
    return {
      url: repository.url,
      hostname: 'github.com',
      kind: 'github',
      scopePath: '/',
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

  const url = normalizeUrl(options.url)
  const hostname = getHostname(url)
  const scopePath = normalizeScopePath(options.scopePath ?? '/')
  const isExcluded = createPathExclusionMatcher(options.excludePathPattern)
  const fetchImpl = options.fetch ?? fetch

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
  candidates: string[]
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
    estimateKind: exceedsHardLimit ? 'lower_bound' : 'exact',
    estimatedPages: visible.length - excludedPages,
    discoveredPages: visible.length,
    excludedPages,
    exceedsHardLimit,
    hardPageLimit,
    pathGroups: groupPaths(visible, groupScope)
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
