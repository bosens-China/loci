import type { SourceKind } from './api.js'
import { extractGithubUrlScopePath, parseGithubRepositoryUrl } from './github-url.js'
import { includePathsContain } from './source-selection.js'
import { extractWebUrlScopePath, scopePathContains } from './source-url.js'

export interface DocumentContentLocation {
  kind: SourceKind
  url: string
  scopePath: string
  includePaths?: string[] | null
  excludePathPattern?: string | null
}

export type DocumentContentRemovalRisk =
  'source_changed' | 'scope_narrowed' | 'selection_changed' | 'exclusion_changed'

/** 网页库和 GitHub 库收窄范围、修改白名单或修改排除规则时都会影响既有正文集合。 */
export function getSourcePatchContentRemovalRisk(
  source: DocumentContentLocation,
  patch: Partial<
    Pick<DocumentContentLocation, 'url' | 'scopePath' | 'includePaths' | 'excludePathPattern'>
  >
): DocumentContentRemovalRisk | null {
  const nextUrl = patch.url ?? source.url
  const nextRepo = parseGithubRepositoryUrl(nextUrl)
  const nextKind: SourceKind = patch.url !== undefined ? (nextRepo ? 'github' : 'web') : source.kind
  const derivedScope =
    patch.url !== undefined && patch.scopePath === undefined
      ? nextRepo
        ? extractGithubUrlScopePath(nextUrl)
        : extractWebUrlScopePath(nextUrl)
      : undefined
  return getDocumentContentRemovalRisk(source, {
    ...source,
    kind: nextKind,
    url: nextUrl,
    scopePath: patch.scopePath ?? derivedScope ?? source.scopePath,
    includePaths: patch.includePaths === undefined ? source.includePaths : patch.includePaths,
    excludePathPattern:
      patch.excludePathPattern === undefined ? source.excludePathPattern : patch.excludePathPattern
  })
}

/** 判断本地文档来源变更是否会在保存事务内裁剪既有正文。 */
export function getDocumentContentRemovalRisk(
  current: DocumentContentLocation,
  next: DocumentContentLocation
): DocumentContentRemovalRisk | null {
  const currentRepository = parseGithubRepositoryUrl(current.url)
  const nextRepository = parseGithubRepositoryUrl(next.url)
  const sourceChanged =
    current.kind !== next.kind ||
    readHostname(current.url) !== readHostname(next.url) ||
    (next.kind === 'github' &&
      (!currentRepository ||
        !nextRepository ||
        currentRepository.identity !== nextRepository.identity))
  if (sourceChanged) return 'source_changed'
  if (!scopePathContains(next.scopePath, current.scopePath)) return 'scope_narrowed'
  if (!includePathsContain(next.includePaths, current.includePaths)) return 'selection_changed'

  const nextExclusion = next.excludePathPattern?.trim() || null
  const currentExclusion = current.excludePathPattern?.trim() || null
  return nextExclusion !== null && nextExclusion !== currentExclusion ? 'exclusion_changed' : null
}

function readHostname(input: string): string | null {
  try {
    return new URL(input).hostname.toLowerCase()
  } catch {
    return null
  }
}
