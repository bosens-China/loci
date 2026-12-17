import type { DatabaseSync } from 'node:sqlite'
import {
  isPathExcluded,
  isRepoPathInScope,
  isUrlInScope,
  toGithubLogicalPathUrl,
  toOpenApiLogicalUrl
} from '@loci/core'

/** 编辑为更窄范围或更新排除规则时，同步移除越界正文与全文索引，并保护 OpenAPI 派生文档不被入口范围误删。 */
export function deleteDocumentsOutsideScope(
  database: DatabaseSync,
  sourceId: string,
  hostname: string,
  scopePath: string,
  excludePathPattern?: string | null,
  kind: 'web' | 'github' = 'web'
): number {
  const documents = database
    .prepare(
      `SELECT d.id, d.url, d.relative_path, t.url AS explicit_url FROM documents d
       LEFT JOIN explicit_page_targets t ON t.source_id = d.source_id AND t.url = d.url
       WHERE d.source_id = ?`
    )
    .all(sourceId) as unknown as Array<{
    id: string
    url: string
    relative_path: string | null
    explicit_url: string | null
  }>
  const outside = documents.filter((document) => {
    if (kind === 'github') {
      if (!document.relative_path) return false
      return (
        !isRepoPathInScope(document.relative_path, scopePath) ||
        isPathExcluded(toGithubLogicalPathUrl(document.relative_path), excludePathPattern)
      )
    }
    if (isOpenApiDerivedDocumentUrl(document.url)) {
      if (!isUrlInScope(document.url, hostname, '/')) return true
      if (isPathExcluded(document.url, excludePathPattern)) return true
      return Boolean(
        document.relative_path &&
        isPathExcluded(
          toOpenApiLogicalUrl(document.url, document.relative_path),
          excludePathPattern
        )
      )
    }
    return (
      isPathExcluded(document.url, excludePathPattern) ||
      !isUrlInScope(document.url, hostname, document.explicit_url ? '/' : scopePath)
    )
  })
  const deleteSearch = database.prepare('DELETE FROM documents_fts WHERE document_id = ?')
  const deleteDocument = database.prepare('DELETE FROM documents WHERE id = ?')
  for (const document of outside) {
    deleteSearch.run(document.id)
    deleteDocument.run(document.id)
  }
  const targets = database
    .prepare('SELECT url FROM explicit_page_targets WHERE source_id = ?')
    .all(sourceId) as unknown as Array<{ url: string }>
  const deleteTarget = database.prepare(
    'DELETE FROM explicit_page_targets WHERE source_id = ? AND url = ?'
  )
  for (const target of targets) {
    if (
      !isUrlInScope(target.url, hostname, '/') ||
      isPathExcluded(target.url, excludePathPattern)
    ) {
      deleteTarget.run(sourceId, target.url)
    }
  }
  return outside.length
}

function isOpenApiDerivedDocumentUrl(input: string): boolean {
  try {
    return new URL(input).hash.startsWith('#loci-openapi=')
  } catch {
    return false
  }
}
