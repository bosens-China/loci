import type {
  SourceCandidateItem,
  SourceInspection,
  SourceInspectionDiscovery,
  SourceOpenApiSummary
} from '@loci/shared'

export interface InspectOpenApiPayload extends Omit<SourceOpenApiSummary, 'tags'> {
  tags?: SourceOpenApiSummary['tags']
  tagCount?: number
}

export interface InspectDisplayRow extends Pick<
  SourceInspection,
  | 'url'
  | 'kind'
  | 'scopePath'
  | 'discovery'
  | 'estimatedPages'
  | 'estimateKind'
  | 'excludedPages'
  | 'githubDefaultBranch'
  | 'githubRevision'
  | 'title'
  | 'description'
  | 'version'
  | 'urlHint'
  | 'itemsPage'
> {
  includePaths?: string[]
  pathGroups?: SourceInspection['pathGroups']
  openApi?: InspectOpenApiPayload
}

const DISCOVERY_LABELS: Record<SourceInspectionDiscovery, string> = {
  llms: 'llms.txt 清单',
  openapi: 'OpenAPI 规范',
  sitemap: 'Sitemap',
  github: 'GitHub 仓库',
  pages: '页面链接',
  unknown: '未知'
}

const MAX_DISPLAY_GROUPS = 25
const MAX_DISPLAY_DESCRIPTION = 160

/**
 * 生成紧凑且稳定的探测 JSON 载荷：
 * - OpenAPI 存在时省略重复的 `pathGroups`；
 * - 展开 `--items` 分页时省略全量 `openApi.tags` / `pathGroups`，仅保留汇总统计与 `tagCount`；
 * - 显式传入 `--select` / `--select-file` 时回显规范化后的 `includePaths`。
 */
export function toInspectPayload(
  row: SourceInspection,
  includePaths?: string[] | null
): InspectDisplayRow {
  const hasItemsPage = row.itemsPage !== undefined
  const openApi: InspectOpenApiPayload | undefined = row.openApi
    ? hasItemsPage
      ? {
          groups: row.openApi.groups,
          operationCount: row.openApi.operationCount,
          schemaCount: row.openApi.schemaCount,
          tagCount: row.openApi.tags.length
        }
      : row.openApi
    : undefined

  return {
    url: row.url,
    kind: row.kind,
    scopePath: row.scopePath,
    ...(includePaths?.length ? { includePaths } : {}),
    discovery: row.discovery,
    estimatedPages: row.estimatedPages,
    estimateKind: row.estimateKind,
    ...(!row.openApi && !hasItemsPage ? { pathGroups: row.pathGroups } : {}),
    excludedPages: row.excludedPages,
    ...(row.title !== undefined && { title: row.title }),
    ...(row.description !== undefined && { description: row.description }),
    ...(row.version !== undefined && { version: row.version }),
    ...(row.githubDefaultBranch !== undefined && {
      githubDefaultBranch: row.githubDefaultBranch
    }),
    ...(row.githubRevision !== undefined && { githubRevision: row.githubRevision }),
    ...(row.urlHint !== undefined && { urlHint: row.urlHint }),
    ...(openApi !== undefined && { openApi }),
    ...(row.itemsPage !== undefined && { itemsPage: row.itemsPage })
  }
}

function formatEstimate(row: InspectDisplayRow): string {
  if (row.estimatedPages === null || row.estimateKind === 'unknown') return '未知'
  const prefix = row.estimateKind === 'lower_bound' ? '至少 ' : ''
  const excluded = row.excludedPages > 0 ? `（已排除 ${row.excludedPages} 页）` : ''
  return `${prefix}${row.estimatedPages} 页${excluded}`
}

function formatCandidateItem(item: SourceCandidateItem): string {
  if (item.kind === 'operation') {
    const method = item.method ? `${item.method.toUpperCase()} ` : ''
    const apiPath = item.apiPath ? ` ${item.apiPath}` : ''
    const tag = item.tag ? `  [${item.tag}]` : ''
    return `    ${item.path}  (${method}${item.title}${apiPath})${tag}`
  }
  return `    ${item.path}  (${item.kind}: ${item.title})`
}

function formatUrlHint(row: InspectDisplayRow): string[] {
  const hint = row.urlHint
  if (!hint) return []
  const lines = ['  URL 线索：']
  if (hint.rawHash) lines.push(`    Hash：${hint.rawHash}`)
  const parts = [
    hint.group ? `分组 ${hint.group}` : '',
    hint.tag ? `Tag ${hint.tag}` : '',
    hint.operationId ? `接口 ${hint.operationId}` : ''
  ].filter(Boolean)
  if (parts.length) lines.push(`    解析：${parts.join(' / ')}`)
  if (hint.matchedPaths.length) {
    lines.push(`    命中逻辑路径：${hint.matchedPaths.join('、')}`)
  }
  return lines
}

function formatOpenApiSummary(row: InspectDisplayRow): string[] {
  const openApi = row.openApi
  if (!openApi) return []
  const tagCount = openApi.tags?.length ?? openApi.tagCount ?? 0
  const lines = [
    `  OpenAPI 规模：${openApi.operationCount} 个接口，${openApi.schemaCount} 个数据模型，${tagCount} 个 Tag`
  ]
  if (openApi.groups.length > 1) {
    lines.push('  OpenAPI 分组：')
    for (const group of openApi.groups) {
      const version = group.version ? ` v${group.version}` : ''
      lines.push(
        `    ${group.name}${version}  (${group.operationCount} 接口 / ${group.schemaCount} 模型)`
      )
    }
  }
  if (openApi.tags && openApi.tags.length > 0) {
    lines.push('  Tag 清单：')
    for (const tag of openApi.tags) {
      const desc = tag.description ? ` — ${tag.description}` : ''
      lines.push(`    ${tag.path}  (${tag.count} 接口)${desc}`)
    }
  }
  return lines
}

function truncateDescription(text: string): string {
  const singleLine = text.replace(/\s+/gu, ' ').trim()
  if (singleLine.length <= MAX_DISPLAY_DESCRIPTION) return singleLine
  return `${singleLine.slice(0, MAX_DISPLAY_DESCRIPTION)}...`
}

/** 将单个探测结果格式化为人类/Agent 可读的中文摘要。 */
export function formatInspectRow(row: InspectDisplayRow): string {
  const kindLabel = row.kind === 'github' ? 'GitHub 仓库' : '网页站点'
  const header = [row.title, row.version ? `v${row.version}` : ''].filter(Boolean).join(' ')
  const lines = [header ? `${header}  (${row.url})` : row.url]
  if (row.description) {
    lines.push(`  简介：${truncateDescription(row.description)}`)
  }
  lines.push(
    `  类型：${kindLabel}  发现方式：${DISCOVERY_LABELS[row.discovery]}  收录路径：${row.scopePath}`
  )
  if (row.includePaths?.length) {
    lines.push(`  白名单筛选：${row.includePaths.join('、')}`)
  }
  lines.push(`  预计页数：${formatEstimate(row)}`)
  lines.push(...formatUrlHint(row))
  if (row.openApi) {
    lines.push(...formatOpenApiSummary(row))
  } else if (row.pathGroups && row.pathGroups.length > 0) {
    lines.push('  目录分布：')
    for (const group of row.pathGroups.slice(0, MAX_DISPLAY_GROUPS)) {
      lines.push(`    ${group.path}  (${group.pages} 页)`)
    }
    if (row.pathGroups.length > MAX_DISPLAY_GROUPS) {
      lines.push(`    ... 另有 ${row.pathGroups.length - MAX_DISPLAY_GROUPS} 个目录`)
    }
  }
  if (row.itemsPage) {
    const { total, offset, limit, truncated, items } = row.itemsPage
    lines.push(
      total === 0
        ? '  候选条目（共 0 条）'
        : `  候选条目（共 ${total} 条，当前 ${offset + 1}-${offset + items.length}）：`
    )
    for (const item of items) {
      lines.push(formatCandidateItem(item))
    }
    if (truncated) {
      lines.push(`    ... 还有更多条目，可传 --offset ${offset + limit} --limit ${limit} 继续查看`)
    }
  }
  return lines.join('\n')
}

/** 将多个探测结果格式化为终端人类可读的中文摘要。 */
export function formatInspectRows(rows: readonly InspectDisplayRow[]): string {
  return rows.map(formatInspectRow).join('\n\n')
}
