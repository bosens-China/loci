import { normalizeIncludePaths } from '@loci/shared'

/** 安全解析 SQLite `include_paths` 列；脏 JSON 或非法路径回退为 null，防止阻断全局查询。 */
export function parseIncludePathsColumn(raw?: string | string[] | null): string[] | null {
  if (!raw) return null
  try {
    const parsed: unknown = Array.isArray(raw) ? raw : JSON.parse(raw)
    if (!Array.isArray(parsed)) return null
    const strings = parsed.filter((item): item is string => typeof item === 'string')
    return normalizeIncludePaths(strings)
  } catch {
    return null
  }
}

export function toSearchTokens(query: string): string[] {
  return [
    ...new Set(
      query
        .normalize('NFKC')
        .trim()
        .split(/[^\p{L}\p{N}_-]+/u)
        .filter((token) => /[\p{L}\p{N}]/u.test(token))
    )
  ]
}

export function toFtsExpression(query: string, operator: 'AND' | 'OR' = 'AND'): string {
  return toSearchTokens(query)
    .map((token) => `"${token.replaceAll('"', '""')}"`)
    .join(` ${operator} `)
}
