import type { SourceKind } from './api.js'
import { parseGithubRepositoryUrl } from './github-url.js'
import { scopePathContains } from './source-url.js'

export interface DocumentContentLocation {
  kind: SourceKind
  url: string
  scopePath: string
  excludePathPattern?: string | null
}

export type DocumentContentRemovalRisk = 'source_changed' | 'scope_narrowed' | 'exclusion_changed'

/** 网页库和 GitHub 库收窄范围或修改排除规则时都会影响既有正文集合。 */
export function getSourcePatchContentRemovalRisk(
  source: DocumentContentLocation,
  patch: Partial<Pick<DocumentContentLocation, 'scopePath' | 'excludePathPattern'>>
): DocumentContentRemovalRisk | null {
  return getDocumentContentRemovalRisk(source, {
    ...source,
    scopePath: patch.scopePath ?? source.scopePath,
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
