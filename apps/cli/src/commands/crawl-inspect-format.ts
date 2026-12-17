import type { SourceEstimateKind, SourceInspectionDiscovery, SourcePathGroup } from '@loci/shared'

export interface InspectDisplayRow {
  url: string
  kind: 'web' | 'github'
  scopePath: string
  discovery: SourceInspectionDiscovery
  estimatedPages: number | null
  estimateKind: SourceEstimateKind
  pathGroups: SourcePathGroup[]
  excludedPages: number
}

const DISCOVERY_LABELS: Record<SourceInspectionDiscovery, string> = {
  llms: 'llms.txt 清单',
  openapi: 'OpenAPI 规范',
  sitemap: 'Sitemap',
  github: 'GitHub 仓库',
  pages: '页面链接',
  unknown: '未知'
}

const MAX_DISPLAY_GROUPS = 10

function formatEstimate(row: InspectDisplayRow): string {
  if (row.estimatedPages === null || row.estimateKind === 'unknown') return '未知'
  const prefix = row.estimateKind === 'lower_bound' ? '至少 ' : ''
  const excluded = row.excludedPages > 0 ? `（已排除 ${row.excludedPages} 页）` : ''
  return `${prefix}${row.estimatedPages} 页${excluded}`
}

/** 将 `--inspect` 探测结果格式化为终端人类可读的中文摘要。 */
export function formatInspectRows(rows: readonly InspectDisplayRow[]): string {
  return rows
    .map((row) => {
      const kindLabel = row.kind === 'github' ? 'GitHub 仓库' : '网页站点'
      const lines = [
        `${row.url}`,
        `  类型：${kindLabel}  发现方式：${DISCOVERY_LABELS[row.discovery]}  收录路径：${row.scopePath}`,
        `  预计页数：${formatEstimate(row)}`
      ]
      if (row.pathGroups.length > 0) {
        lines.push('  目录分布：')
        for (const group of row.pathGroups.slice(0, MAX_DISPLAY_GROUPS)) {
          lines.push(`    ${group.path}  (${group.pages} 页)`)
        }
        if (row.pathGroups.length > MAX_DISPLAY_GROUPS) {
          lines.push(`    ... 另有 ${row.pathGroups.length - MAX_DISPLAY_GROUPS} 个目录`)
        }
      }
      return lines.join('\n')
    })
    .join('\n\n')
}
