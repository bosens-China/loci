import type { SourceCandidateItem, SourceInspectionItemsPage, SourcePathGroup } from '@loci/shared'
import { decodePathname } from '@loci/shared'

export const DEFAULT_INSPECT_ITEMS_LIMIT = 50
export const MAX_INSPECT_ITEMS_LIMIT = 500

/** 过滤并分页暴露候选页面/接口条目清单（仅在 includeItems=true 时构造）。 */
export function paginateCandidateItems(
  candidates: readonly SourceCandidateItem[],
  options: {
    query?: string
    offset?: number
    limit?: number
  }
): SourceInspectionItemsPage {
  const query = options.query?.trim().toLowerCase() ?? ''
  const filtered = query ? candidates.filter((item) => matchesQuery(item, query)) : [...candidates]
  const offset = Math.max(0, Math.floor(options.offset ?? 0))
  const rawLimit = Math.floor(options.limit ?? DEFAULT_INSPECT_ITEMS_LIMIT)
  const limit = Math.max(1, Math.min(rawLimit, MAX_INSPECT_ITEMS_LIMIT))
  const items = filtered.slice(offset, offset + limit)
  return {
    total: filtered.length,
    offset,
    limit,
    truncated: offset + items.length < filtered.length,
    items
  }
}

function matchesQuery(item: SourceCandidateItem, query: string): boolean {
  const fields = [
    item.path,
    item.title,
    item.tag,
    item.group,
    item.method,
    item.apiPath,
    item.operationId,
    item.description
  ]
  return fields.some((field) => field !== undefined && field.toLowerCase().includes(query))
}

/** 按解码后的可读路径汇总目录分布；OpenAPI 可关闭 25 条截断以暴露全部 Tag。 */
export function groupLogicalPaths(
  paths: readonly string[],
  scopePath: string,
  maxGroups: number | null = 25
): SourcePathGroup[] {
  const scopeSegments = splitDecodedSegments(scopePath)
  const counts = new Map<string, number>()
  for (const raw of paths) {
    const pathSegments = splitDecodedSegments(raw)
    const length = Math.min(pathSegments.length, scopeSegments.length + 1)
    const path = length ? `/${pathSegments.slice(0, length).join('/')}` : '/'
    counts.set(path, (counts.get(path) ?? 0) + 1)
  }
  const sorted = [...counts.entries()]
    .map(([path, pages]) => ({ path, pages }))
    .sort((left, right) => right.pages - left.pages || left.path.localeCompare(right.path))
  return maxGroups === null ? sorted : sorted.slice(0, maxGroups)
}

export function groupUrlPaths(
  urls: readonly string[],
  scopePath: string,
  maxGroups: number | null = 25
): SourcePathGroup[] {
  const paths = urls.map((input) => decodePathname(new URL(input).pathname))
  return groupLogicalPaths(paths, scopePath, maxGroups)
}

export function splitDecodedSegments(pathname: string): string[] {
  return decodePathname(pathname).split('/').filter(Boolean)
}
