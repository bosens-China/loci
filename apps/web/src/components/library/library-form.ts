import { getDocumentContentRemovalRisk, type SourceKind } from '@loci/shared'

interface StoredLibraryLocation {
  kind: SourceKind
  url: string
  scopePath: string
  excludePathPattern?: string | null
}

/** 返回保存前需要展示的正文删除风险；扩大范围或清空排除规则不会触发误导性警告。 */
export function getLocalLibraryRemovalWarning(
  current: StoredLibraryLocation,
  next: StoredLibraryLocation
): string | null {
  const risk = getDocumentContentRemovalRisk(current, next)
  if (risk === 'source_changed') {
    return '文档来源切换会立即删除现有正文和搜索索引。保存后需要重新同步。'
  }
  return risk ? '收窄收录范围或新增、修改排除规则会立即删除不再匹配的正文和搜索索引。' : null
}
