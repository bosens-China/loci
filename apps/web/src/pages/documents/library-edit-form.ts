import {
  DEFAULT_LIBRARY_CATEGORY,
  DEFAULT_LIBRARY_VERSION,
  type DocumentSource,
  type UpdateSourceInput
} from '@loci/shared'

export interface LibraryMetaFormValue {
  name: string
  category?: string | null
  version?: string | null
}

/**
 * 将「编辑信息」弹窗的值合并到现有文档库记录中生成 UpdateSourceInput。
 * 仅修改名称、分类与版本，完整保留原有来源 URL 与全部采集规则字段。
 */
export function toLibraryMetaUpdateInput(
  current: DocumentSource,
  values: LibraryMetaFormValue
): UpdateSourceInput {
  return {
    name: values.name.trim() || current.name,
    category: values.category?.trim() || DEFAULT_LIBRARY_CATEGORY,
    version: values.version?.trim() || DEFAULT_LIBRARY_VERSION,
    url: current.url,
    kind: current.kind,
    mode: current.mode,
    pageLimit: current.pageLimit,
    scopePath: current.scopePath,
    includePaths: current.includePaths ?? null,
    excludePathPattern: current.excludePathPattern ?? null,
    httpConcurrency: current.httpConcurrency,
    browserConcurrency: current.browserConcurrency,
    githubArchiveLimitMb: current.githubArchiveLimitMb,
    githubMarkdownLimitMb: current.githubMarkdownLimitMb
  }
}
