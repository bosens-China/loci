import { parseOpenApiUrlHint } from '@loci/shared'
import { createOpenApiDocumentProjection, projectOpenApiDocuments } from './openapi-documents.js'
import {
  discoverOpenApiEntries,
  looksLikeOpenApiDocumentationUrl,
  type OpenApiEntry
} from './openapi.js'
import { resolveOpenApiHashMatchedPaths } from './openapi-selection.js'
import type { CrawledDocument, FetchOptions } from './types.js'

/**
 * 将带 Knife4j/Swagger/Loci hash 深链的 OpenAPI URL 直接解析为对应的 Markdown 文档与递归 `$ref` 闭包，
 * 避免 `fetchPages` 回退到浏览器渲染 `/doc.html` 空壳首页。
 */
export async function fetchOpenApiTargetDocuments(
  targetUrl: string,
  hostname: string,
  options: {
    fetchImpl?: FetchOptions['fetchImpl']
    lookup?: FetchOptions['lookup']
    signal?: AbortSignal
    excludePathPattern?: string | null
  } = {}
): Promise<{
  title?: string
  matchedPaths: string[]
  iconUrl: string | null
  documents: CrawledDocument[]
} | null> {
  if (!parseOpenApiUrlHint(targetUrl) || !looksLikeOpenApiDocumentationUrl(targetUrl)) {
    return null
  }
  const entries = await discoverOpenApiEntries(targetUrl, hostname, options)
  if (!entries.length) return null
  const baseProjection = createOpenApiDocumentProjection(entries)
  const matchedPaths = resolveOpenApiHashMatchedPaths(targetUrl, baseProjection.candidateItems)
  if (!matchedPaths.length) return null
  const projected = projectOpenApiDocuments(entries, {
    baseUrl: targetUrl,
    includePaths: matchedPaths,
    excludePathPattern: options.excludePathPattern
  })
  const title = resolveOpenApiTitle(entries)
  const crawledAt = new Date().toISOString()
  return {
    ...(title ? { title } : {}),
    matchedPaths,
    iconUrl: new URL('/favicon.ico', targetUrl).toString(),
    documents: projected.map((doc) => ({
      ...doc,
      language: 'und',
      crawledAt,
      fetchMode: 'http' as const
    }))
  }
}

export function resolveOpenApiTitle(entries: readonly OpenApiEntry[]): string | undefined {
  const productTitles = [
    ...new Set(
      entries
        .map((entry) => entry.productTitle?.trim() || entry.title.trim())
        .filter((value) => Boolean(value))
    )
  ]
  return productTitles[0]
}
