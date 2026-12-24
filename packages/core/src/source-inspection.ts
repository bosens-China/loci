import {
  DOCUMENT_SOURCE_LIMITS,
  cleanAutoSourceTitle,
  createPathExclusionMatcher,
  decodePathname,
  deriveUrlPathTitle,
  extractWebUrlScopePath,
  isPathIncluded,
  normalizeIncludePaths,
  parseGithubRepositoryUrl,
  parseOpenApiUrlHint,
  type SourceCandidateItem,
  type SourceEstimateKind,
  type SourceInspection,
  type SourceInspectionDiscovery
} from '@loci/shared'
import { throwIfAborted } from './abort.js'
import { fetchHttpPage } from './http-page.js'
import { discoverLlmsManifest } from './llms.js'
import { discoverOpenApiEntries } from './openapi.js'
import { discoverSitemapUrls } from './sitemap.js'
import { isUrlInScope, normalizeScopePath } from './scope.js'
import { inspectGithubSource, inspectOpenApiSource } from './source-inspection-handlers.js'
import { groupUrlPaths, paginateCandidateItems } from './source-inspection-items.js'
import { SsrfBlockedError, type HostAddressLookup } from './ssrf.js'
import { getHostname, normalizeUrl } from './url.js'

export type {
  SourceCandidateItem,
  SourceCandidateItemKind,
  SourceEstimateKind,
  SourceInspectUrlHint,
  SourceInspection,
  SourceInspectionDiscovery,
  SourceInspectionItemsPage,
  SourceOpenApiGroup,
  SourceOpenApiSummary,
  SourceOpenApiTag,
  SourcePathGroup
} from '@loci/shared'

export interface InspectSourceOptions {
  url: string
  scopePath?: string
  includePaths?: readonly string[] | null
  excludePathPattern?: string | null
  includeItems?: boolean
  query?: string
  offset?: number
  limit?: number
  fetch?: typeof fetch
  lookup?: HostAddressLookup
  signal?: AbortSignal
}

/**
 * 只读两级来源探测：
 * 1. 概览层默认返回元信息（title/description/version）、urlHint、总规模与可读分组（OpenAPI 全量 Tag）；
 * 2. 条目层（includeItems: true）返回支持关键词与分页筛选的候选清单，供宿主 Agent 自主筛选。
 */
export async function inspectSource(options: InspectSourceOptions): Promise<SourceInspection> {
  const hardPageLimit = DOCUMENT_SOURCE_LIMITS.pageLimit.max
  const includePaths = normalizeIncludePaths(options.includePaths)
  const isExcluded = createPathExclusionMatcher(options.excludePathPattern)
  const repository = parseGithubRepositoryUrl(options.url)

  if (repository) {
    return inspectGithubSource(
      repository,
      options,
      includePaths,
      isExcluded,
      options.fetch ?? fetch
    )
  }

  const rawUrl = options.url.trim()
  const url = normalizeUrl(rawUrl)
  const hostname = getHostname(url)
  const derivedScopePath = extractWebUrlScopePath(url)
  const scopePath = normalizeScopePath(options.scopePath ?? derivedScopePath)
  const parsedHint = parseOpenApiUrlHint(rawUrl)

  const llmsResult = await discoverLlmsManifest(url, hostname, scopePath, hardPageLimit + 1, {
    fetchImpl: options.fetch,
    lookup: options.lookup,
    signal: options.signal
  })
  if (
    hasSurvivingCandidates(
      llmsResult.entries.map((item) => item.url),
      includePaths,
      isExcluded
    )
  ) {
    const candidates: SourceCandidateItem[] = llmsResult.entries.map((item) => ({
      path: decodePathname(new URL(item.url).pathname),
      title: item.title,
      url: item.url,
      kind: 'page'
    }))
    const meta = await tryReadEntryMetadata(
      url,
      hostname,
      options.fetch,
      options.lookup,
      options.signal
    )
    const rawTitle = meta?.title ?? llmsResult.title
    const title = rawTitle ? cleanAutoSourceTitle(rawTitle) || undefined : undefined
    return buildWebInspection({
      url,
      scopePath,
      discovery: 'llms',
      candidates,
      includePaths,
      isExcluded,
      options,
      title,
      description: meta?.description
    })
  }

  const openapi = await discoverOpenApiEntries(rawUrl, hostname, {
    fetchImpl: options.fetch,
    lookup: options.lookup,
    signal: options.signal
  })
  const openApiSpecs = isExcluded ? openapi.filter((entry) => !isExcluded(entry.url)) : openapi
  if (openApiSpecs.length) {
    return inspectOpenApiSource(openApiSpecs, {
      rawUrl,
      url,
      scopePath: options.scopePath !== undefined ? scopePath : '/',
      includePaths,
      excludePathPattern: options.excludePathPattern,
      isExcluded,
      parsedHint,
      options
    })
  }

  const sitemap = await discoverSitemapUrls(
    url,
    hostname,
    hardPageLimit,
    { fetchImpl: options.fetch, lookup: options.lookup, signal: options.signal },
    scopePath
  )
  if (hasSurvivingCandidates(sitemap, includePaths, isExcluded)) {
    const candidates: SourceCandidateItem[] = sitemap.map((itemUrl) => ({
      path: decodePathname(new URL(itemUrl).pathname),
      title: deriveUrlPathTitle(itemUrl),
      url: itemUrl,
      kind: 'page'
    }))
    const meta = await tryReadEntryMetadata(
      url,
      hostname,
      options.fetch,
      options.lookup,
      options.signal
    )
    const title = meta?.title ? cleanAutoSourceTitle(meta.title) || undefined : undefined
    return buildWebInspection({
      url,
      scopePath,
      discovery: 'sitemap',
      candidates,
      includePaths,
      isExcluded,
      options,
      title,
      description: meta?.description
    })
  }

  // 轻量清单均缺失时，退回到单次入口 HTTP 抓取，提取元信息与范围内的站内链接作为下界提示。
  const entry = await discoverEntryPage(
    url,
    hostname,
    scopePath,
    options.fetch,
    options.lookup,
    options.signal
  )
  if (
    entry &&
    hasSurvivingCandidates(
      entry.candidates.map((item) => item.url),
      includePaths,
      isExcluded
    )
  ) {
    const title = entry.title ? cleanAutoSourceTitle(entry.title) || undefined : undefined
    return buildWebInspection({
      url,
      scopePath,
      discovery: 'pages',
      candidates: entry.candidates,
      includePaths,
      isExcluded,
      options,
      forcedEstimateKind: 'lower_bound',
      title,
      description: entry.description
    })
  }

  return {
    url,
    kind: 'web',
    scopePath,
    discovery: 'unknown',
    estimateKind: 'unknown',
    estimatedPages: null,
    excludedPages: 0,
    pathGroups: [],
    ...(entry?.title ? { title: cleanAutoSourceTitle(entry.title) || entry.title } : {}),
    ...(entry?.description ? { description: entry.description } : {}),
    ...(parsedHint ? { urlHint: { ...parsedHint, matchedPaths: [] } } : {})
  }
}

async function discoverEntryPage(
  url: string,
  hostname: string,
  scopePath: string,
  fetchImpl: typeof fetch | undefined,
  lookup: HostAddressLookup | undefined,
  signal?: AbortSignal
): Promise<{ title?: string; description?: string; candidates: SourceCandidateItem[] } | null> {
  try {
    const entry = await fetchHttpPage(url, {
      fetchImpl,
      lookup,
      originHostname: hostname,
      maxRetries: 0,
      signal
    })
    throwIfAborted(signal)
    if (entry.status < 200 || entry.status >= 300 || !entry.page) return null
    const rawTitle = entry.page.title.trim()
    const title =
      rawTitle && rawTitle.toLowerCase() !== hostname.toLowerCase() ? rawTitle : undefined
    const description = entry.page.description?.trim() || undefined
    const resolvedUrl = safeNormalizeUrl(entry.url)
    if (!resolvedUrl || !isUrlInScope(resolvedUrl, hostname, scopePath)) {
      return { title, description, candidates: [] }
    }
    const candidateMap = new Map<string, SourceCandidateItem>()
    candidateMap.set(resolvedUrl, {
      path: decodePathname(new URL(resolvedUrl).pathname),
      title: rawTitle || deriveUrlPathTitle(resolvedUrl),
      url: resolvedUrl,
      kind: 'page'
    })
    const rawLinks =
      entry.page.linkCandidates ??
      entry.page.links.map((link) => ({ url: link, title: deriveUrlPathTitle(link) }))
    for (const link of rawLinks) {
      const normalized = safeNormalizeUrl(link.url)
      if (
        !normalized ||
        !isUrlInScope(normalized, hostname, scopePath) ||
        candidateMap.has(normalized)
      ) {
        continue
      }
      candidateMap.set(normalized, {
        path: decodePathname(new URL(normalized).pathname),
        title: link.title || deriveUrlPathTitle(normalized),
        url: normalized,
        kind: 'page'
      })
    }
    return candidateMap.size <= 1
      ? { title, description, candidates: [] }
      : { title, description, candidates: [...candidateMap.values()] }
  } catch (error) {
    throwIfAborted(signal)
    if (error instanceof SsrfBlockedError) throw error
    return null
  }
}

async function tryReadEntryMetadata(
  url: string,
  hostname: string,
  fetchImpl: typeof fetch | undefined,
  lookup: HostAddressLookup | undefined,
  signal?: AbortSignal
): Promise<{ title?: string; description?: string } | null> {
  try {
    const entry = await fetchHttpPage(url, {
      fetchImpl,
      lookup,
      originHostname: hostname,
      maxRetries: 0,
      signal
    })
    throwIfAborted(signal)
    if (entry.status < 200 || entry.status >= 300 || !entry.page) return null
    const rawTitle = entry.page.title.trim()
    const title =
      rawTitle && rawTitle.toLowerCase() !== hostname.toLowerCase() ? rawTitle : undefined
    const description = entry.page.description?.trim() || undefined
    return title || description ? { title, description } : null
  } catch (error) {
    throwIfAborted(signal)
    if (error instanceof SsrfBlockedError) throw error
    return null
  }
}

function buildWebInspection(context: {
  url: string
  scopePath: string
  discovery: Exclude<SourceInspectionDiscovery, 'github' | 'unknown' | 'openapi'>
  candidates: SourceCandidateItem[]
  includePaths: string[] | null
  isExcluded?: (url: string) => boolean
  options: InspectSourceOptions
  forcedEstimateKind?: SourceEstimateKind
  title?: string
  description?: string
}): SourceInspection {
  const hardPageLimit = DOCUMENT_SOURCE_LIMITS.pageLimit.max
  const exceedsHardLimit = context.candidates.length > hardPageLimit
  const visible = context.candidates.slice(0, hardPageLimit + 1)
  const surviving = visible.filter(
    (item) => !context.isExcluded?.(item.url) && isPathIncluded(item.path, context.includePaths)
  )
  return {
    url: context.url,
    kind: 'web',
    scopePath: context.scopePath,
    discovery: context.discovery,
    estimateKind: context.forcedEstimateKind ?? (exceedsHardLimit ? 'lower_bound' : 'exact'),
    estimatedPages: surviving.length,
    excludedPages: Math.max(0, visible.length - surviving.length),
    pathGroups: groupUrlPaths(
      visible.map((item) => item.url),
      context.scopePath
    ),
    ...(context.title ? { title: context.title } : {}),
    ...(context.description ? { description: context.description } : {}),
    ...(context.options.includeItems
      ? {
          itemsPage: paginateCandidateItems(surviving, {
            query: context.options.query,
            offset: context.options.offset,
            limit: context.options.limit
          })
        }
      : {})
  }
}

function hasSurvivingCandidates(
  candidates: readonly string[],
  includePaths: string[] | null,
  isExcluded?: (url: string) => boolean
): boolean {
  if (!candidates.length) return false
  return candidates.some((candidate) => {
    if (isExcluded?.(candidate)) return false
    if (!includePaths?.length) return true
    try {
      return isPathIncluded(decodePathname(new URL(candidate).pathname), includePaths)
    } catch {
      return false
    }
  })
}

function safeNormalizeUrl(input: string): string | undefined {
  try {
    return normalizeUrl(input)
  } catch {
    return undefined
  }
}
