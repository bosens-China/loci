import type { DatabaseSync } from 'node:sqlite'
import {
  isPathExcluded,
  isRepoPathInScope,
  isUrlInScope,
  toGithubLogicalPathUrl,
  toOpenApiLogicalUrl
} from '@loci/core'
import { decodePathname, isPathIncluded } from '@loci/shared'

/** 编辑为更窄范围、修改白名单或更新排除规则时，同步移除越界正文与全文索引，并保护 OpenAPI 派生文档不被入口范围误删。 */
export function deleteDocumentsOutsideScope(
  database: DatabaseSync,
  sourceId: string,
  hostname: string,
  scopePath: string,
  excludePathPattern?: string | null,
  kind: 'web' | 'github' = 'web',
  includePaths?: readonly string[] | null
): number {
  const documents = database
    .prepare(
      `SELECT d.id, d.url, d.relative_path, t.url AS explicit_url FROM documents d
       LEFT JOIN explicit_page_targets t ON t.source_id = d.source_id AND t.url = d.url
       WHERE d.source_id = ? AND d.manual = 0`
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
        !isPathIncluded(`/${document.relative_path}`, includePaths) ||
        isPathExcluded(toGithubLogicalPathUrl(document.relative_path), excludePathPattern)
      )
    }
    if (isOpenApiDerivedDocumentUrl(document.url)) {
      if (!isUrlInScope(document.url, hostname, '/')) return true
      if (isPathExcluded(document.url, excludePathPattern)) return true
      if (!document.relative_path) return false
      const logical = `/${document.relative_path.replace(/^\/+/u, '')}`
      // 保护 OpenAPI 数据模型与概览文档，防止配置变更在重新解析 $ref 闭包前误删被引用的 DTO。
      if (
        logical.includes('/数据模型/') ||
        logical.endsWith('/index.md') ||
        logical === '/index.md'
      ) {
        return false
      }
      // 兼容省略单分组前缀（如 /all）的 OpenAPI 白名单，避免误删已选模块。
      const firstSlash = logical.indexOf('/', 1)
      const unrooted = firstSlash > 1 ? logical.slice(firstSlash) : undefined
      if (
        includePaths?.length &&
        !isPathIncluded(logical, includePaths) &&
        !(unrooted && isPathIncluded(unrooted, includePaths))
      ) {
        return true
      }
      return isPathExcluded(
        toOpenApiLogicalUrl(document.url, document.relative_path),
        excludePathPattern
      )
    }
    const decodedPath = safeDecodedPathname(document.url)
    return (
      isPathExcluded(document.url, excludePathPattern) ||
      (!document.explicit_url && !isPathIncluded(decodedPath, includePaths)) ||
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

function safeDecodedPathname(input: string): string {
  try {
    return decodePathname(new URL(input).pathname)
  } catch {
    return '/'
  }
}

function isOpenApiDerivedDocumentUrl(input: string): boolean {
  try {
    return new URL(input).hash.startsWith('#loci-openapi=')
  } catch {
    return false
  }
}
