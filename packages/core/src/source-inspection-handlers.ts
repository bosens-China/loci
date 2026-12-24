import {
  DOCUMENT_SOURCE_LIMITS,
  isPathIncluded,
  normalizeScopePath,
  parseGithubRepositoryUrl,
  parseOpenApiUrlHint,
  extractGithubUrlScopePath,
  type SourceCandidateItem,
  type SourceInspectUrlHint,
  type SourceInspection
} from '@loci/shared'
import { throwIfAborted } from './abort.js'
import { readGithubRepositoryMetadata, readGithubRepositoryTree } from './github-download.js'
import type { OpenApiEntry } from './openapi.js'
import { resolveOpenApiTitle } from './openapi-targets.js'
import { createOpenApiDocumentProjection, planOpenApiEntries } from './openapi-documents.js'
import { filterPlannedOpenApiEntry, resolveOpenApiHashMatchedPaths } from './openapi-selection.js'
import { isRepoPathInScope, toGithubLogicalPathUrl } from './scope.js'
import type { InspectSourceOptions } from './source-inspection.js'
import { groupLogicalPaths, paginateCandidateItems } from './source-inspection-items.js'

/** GitHub 仓库的只读元信息、递归目录树分组与候选清单探测。 */
export async function inspectGithubSource(
  repository: NonNullable<ReturnType<typeof parseGithubRepositoryUrl>>,
  options: InspectSourceOptions,
  includePaths: string[] | null,
  isExcluded: ((url: string) => boolean) | undefined,
  fetchImpl: typeof fetch
): Promise<SourceInspection> {
  const hardPageLimit = DOCUMENT_SOURCE_LIMITS.pageLimit.max
  const scopePath = normalizeScopePath(options.scopePath ?? extractGithubUrlScopePath(options.url))
  const metadata = await readGithubRepositoryMetadata(repository, fetchImpl, options.signal)
  let tree = null
  try {
    tree = await readGithubRepositoryTree(repository, metadata.revision, fetchImpl, options.signal)
  } catch {
    throwIfAborted(options.signal)
    tree = null
  }
  const baseMeta = {
    title: metadata.name ?? repository.repo,
    ...(metadata.description ? { description: metadata.description } : {}),
    githubDefaultBranch: metadata.defaultBranch,
    githubRevision: metadata.revision
  }
  if (!tree || tree.truncated) {
    return {
      url: repository.url,
      kind: 'github',
      scopePath,
      discovery: 'github',
      estimateKind: 'unknown',
      estimatedPages: null,
      excludedPages: 0,
      pathGroups: [],
      ...baseMeta
    }
  }
  const repoPaths = tree.markdownPaths.filter((path) => isRepoPathInScope(path, scopePath))
  const exceedsHardLimit = repoPaths.length > hardPageLimit
  const visiblePaths = repoPaths.slice(0, hardPageLimit + 1)
  const visibleCandidates: SourceCandidateItem[] = visiblePaths.map((relativePath) => ({
    path: `/${relativePath}`,
    title: relativePath.split('/').at(-1) ?? relativePath,
    url: `https://github.com/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.repo)}/blob/${encodeURIComponent(metadata.revision)}/${relativePath.split('/').map(encodeURIComponent).join('/')}`,
    kind: 'page'
  }))
  const excludedCount = isExcluded
    ? visiblePaths.filter((path) => isExcluded(toGithubLogicalPathUrl(path))).length
    : 0
  const survivingCandidates = visibleCandidates.filter((item) => {
    const logicalUrl = toGithubLogicalPathUrl(item.path.slice(1))
    return !isExcluded?.(logicalUrl) && isPathIncluded(item.path, includePaths)
  })
  return {
    url: repository.url,
    kind: 'github',
    scopePath,
    discovery: 'github',
    estimateKind: exceedsHardLimit ? 'lower_bound' : 'exact',
    estimatedPages: survivingCandidates.length,
    excludedPages:
      excludedCount + Math.max(0, visiblePaths.length - excludedCount - survivingCandidates.length),
    pathGroups: groupLogicalPaths(
      visiblePaths.map((path) => `/${path}`),
      scopePath
    ),
    ...baseMeta,
    ...(options.includeItems
      ? {
          itemsPage: paginateCandidateItems(survivingCandidates, {
            query: options.query,
            offset: options.offset,
            limit: options.limit
          })
        }
      : {})
  }
}

/** OpenAPI 规范的只读元信息、全量 Tag、URL hash 线索与可过滤条目清单探测。 */
export function inspectOpenApiSource(
  entries: readonly OpenApiEntry[],
  context: {
    rawUrl: string
    url: string
    scopePath: string
    includePaths: string[] | null
    excludePathPattern?: string | null
    isExcluded?: (url: string) => boolean
    parsedHint?: ReturnType<typeof parseOpenApiUrlHint>
    options: InspectSourceOptions
  }
): SourceInspection {
  const hardPageLimit = DOCUMENT_SOURCE_LIMITS.pageLimit.max
  const allProjection = createOpenApiDocumentProjection(entries, { baseUrl: context.url })
  const plans = planOpenApiEntries(entries)
  const filteredPlans = plans.map((plan) =>
    filterPlannedOpenApiEntry(plan, {
      baseUrl: context.url,
      scopePath: context.scopePath,
      includePaths: context.includePaths,
      excludePathPattern: context.excludePathPattern
    })
  )
  const filteredCount = filteredPlans.reduce(
    (count, plan) =>
      count + (plan.overviewIncluded ? 1 : 0) + plan.operations.length + plan.schemas.length,
    0
  )
  const discoveredPages = allProjection.total
  const exceedsHardLimit = filteredCount > hardPageLimit

  const title = resolveOpenApiTitle(entries)
  const firstEntry = entries[0]
  const matchedPaths = context.parsedHint
    ? resolveOpenApiHashMatchedPaths(context.rawUrl, allProjection.candidateItems)
    : []
  const urlHint: SourceInspectUrlHint | undefined = context.parsedHint
    ? { ...context.parsedHint, matchedPaths }
    : undefined

  const hasFilter = Boolean(
    context.includePaths?.length || context.scopePath !== '/' || context.isExcluded
  )
  let exposedItems = allProjection.candidateItems
  if (hasFilter) {
    const keptUrls = new Set<string>()
    filteredPlans.forEach((filtered, idx) => {
      const plan = plans[idx]!
      if (filtered.overviewIncluded) keptUrls.add(plan.overviewUrl)
      for (const op of filtered.operations) keptUrls.add(op.url)
      for (const schema of filtered.schemas) keptUrls.add(schema.url)
    })
    exposedItems = allProjection.candidateItems.filter((item) => keptUrls.has(item.url))
  }

  return {
    url: context.url,
    kind: 'web',
    scopePath: context.scopePath,
    discovery: 'openapi',
    estimateKind: exceedsHardLimit ? 'lower_bound' : 'exact',
    estimatedPages: filteredCount,
    excludedPages: Math.max(0, discoveredPages - filteredCount),
    // OpenAPI 模式直接通过 openApi.tags 暴露全量分组，不再重复生成 pathGroups。
    pathGroups: [],
    ...(title ? { title } : {}),
    ...(firstEntry?.description ? { description: firstEntry.description } : {}),
    ...(firstEntry?.version ? { version: firstEntry.version } : {}),
    ...(urlHint ? { urlHint } : {}),
    openApi: allProjection.summary,
    ...(context.options.includeItems
      ? {
          itemsPage: paginateCandidateItems(exposedItems, {
            query: context.options.query,
            offset: context.options.offset,
            limit: context.options.limit
          })
        }
      : {})
  }
}
