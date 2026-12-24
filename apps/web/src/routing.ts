export interface DocumentSearch {
  source?: string
  doc?: string
  q?: string
}

/** Router 会 JSON 解析查询值；这里恢复原有 URLSearchParams 的字符串语义。 */
export function parseDocumentSearch(search: Record<string, unknown>): DocumentSearch {
  return {
    source: optionalString(search.source),
    doc: optionalString(search.doc),
    q: optionalString(search.q)
  }
}

/** 清理空查询字段，保证导航参数紧凑稳定。 */
export function canonicalDocumentSearch(search: DocumentSearch): DocumentSearch {
  return compactSearch({
    source: search.source,
    doc: search.doc,
    q: search.q
  })
}

function optionalString(value: unknown): string | undefined {
  if (typeof value === 'string') return value || undefined
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return undefined
}

function compactSearch(search: DocumentSearch): DocumentSearch {
  return Object.fromEntries(
    Object.entries(search).filter(([, value]) => value !== undefined && value !== '')
  ) as DocumentSearch
}
