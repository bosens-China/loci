import {
  DEFAULT_LIBRARY_CATEGORY,
  DEFAULT_LIBRARY_VERSION,
  DOCUMENT_SOURCE_DEFAULTS,
  deriveSourceName,
  getSourceScopeOptions,
  normalizeScopePath,
  parseGithubRepositoryUrl,
  type CreateSourceInput,
  type DocumentSource,
  type SourceInspection,
  type SourceScopeOption
} from '@loci/shared'

export interface SourceFormValue {
  category?: string | null
  version?: string | null
  name: string
  url: string
  scopePath?: string
}

/** 编辑已有文档库时保留的底层抓取配置，不在弹窗中暴露机械参数。 */
export type PreservedSourceFields = Partial<
  Pick<
    DocumentSource,
    | 'mode'
    | 'pageLimit'
    | 'excludePathPattern'
    | 'httpConcurrency'
    | 'browserConcurrency'
    | 'githubArchiveLimitMb'
    | 'githubMarkdownLimitMb'
  >
>

/** 校验收录路径格式：允许留空（默认 /），非空时对齐 @loci/shared 的站点内路径规则。 */
export function validateScopePathField(value: unknown): string | null {
  if (value === null || value === undefined) return null
  const text = typeof value === 'string' ? value.trim() : String(value).trim()
  if (!text) return null
  try {
    normalizeScopePath(text)
    return null
  } catch (error) {
    return error instanceof Error ? error.message : '收录路径必须以 / 开头'
  }
}

/** 从 GitHub /tree/<ref>/<subpath> 或 /blob/<ref>/<subpath> 链接提取候选子目录路径。 */
export function extractGithubScopeCandidates(input: string): string[] {
  const trimmed = input.trim()
  if (!parseGithubRepositoryUrl(trimmed)) return []
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return []
  }
  const segments = url.pathname.split('/').filter(Boolean)
  const kind = segments[2]
  if ((kind !== 'tree' && kind !== 'blob') || segments.length <= 4) return []
  const rawSubSegments = kind === 'blob' ? segments.slice(4, -1) : segments.slice(4)
  if (rawSubSegments.length === 0) return []

  const candidates: string[] = []
  let current = ''
  for (const segment of rawSubSegments) {
    let decoded = segment
    try {
      decoded = decodeURIComponent(segment)
    } catch {
      // 保留原始片段，避免非法百分号编码导致候选路径生成失败
    }
    current += `/${decoded}`
    candidates.push(current)
  }
  return candidates
}

/** 若用户输入了带子目录的 GitHub 链接，返回最深一层目录作为推荐默认收录路径。 */
export function inferGithubDefaultScopePath(input: string): string | null {
  const candidates = extractGithubScopeCandidates(input)
  return candidates.at(-1) ?? null
}

/** 根据当前 URL 与规模探测结果生成收录路径候选项（同时支持文档站与 GitHub 仓库）。 */
export function buildScopePathOptions(
  url: string,
  inspection?: Pick<SourceInspection, 'pathGroups'> | null
): SourceScopeOption[] {
  const trimmed = url.trim()
  const github = Boolean(parseGithubRepositoryUrl(trimmed))
  const seen = new Set<string>()
  const options: SourceScopeOption[] = []

  const append = (value: string, label: string): void => {
    if (seen.has(value)) return
    seen.add(value)
    options.push({ value, label })
  }

  if (github) {
    append('/', '整个仓库 (/)')
    for (const candidate of extractGithubScopeCandidates(trimmed)) {
      append(candidate, candidate)
    }
  } else {
    for (const option of getSourceScopeOptions(trimmed)) {
      append(option.value, option.value === '/' ? '整个站点 (/)' : option.label)
    }
    if (options.length === 0) {
      append('/', '整个站点 (/)')
    }
  }

  for (const group of inspection?.pathGroups ?? []) {
    const path = group.path.trim()
    if (!path.startsWith('/')) continue
    append(path, `${path}（约 ${group.pages} 页）`)
  }

  return options
}

function safeNormalizeScopePath(scopePath?: string): string {
  const raw = scopePath?.trim()
  if (!raw) return DOCUMENT_SOURCE_DEFAULTS.scopePath
  try {
    return normalizeScopePath(raw)
  } catch {
    return raw
  }
}

/** 将轻量表单值转换为文档库 API 输入；编辑时完整保留既有的底层配置字段。 */
export function toSourceInput(
  value: SourceFormValue,
  existing?: PreservedSourceFields | null
): CreateSourceInput {
  const trimmedUrl = value.url.trim()
  const github = Boolean(parseGithubRepositoryUrl(trimmedUrl))
  const name = value.name?.trim() || inferDefaultName(trimmedUrl)

  return {
    name,
    category: value.category?.trim() || DEFAULT_LIBRARY_CATEGORY,
    version: value.version?.trim() || DEFAULT_LIBRARY_VERSION,
    url: trimmedUrl,
    kind: github ? 'github' : 'web',
    mode: github
      ? DOCUMENT_SOURCE_DEFAULTS.mode
      : (existing?.mode ?? DOCUMENT_SOURCE_DEFAULTS.mode),
    pageLimit: existing?.pageLimit ?? DOCUMENT_SOURCE_DEFAULTS.pageLimit,
    scopePath: safeNormalizeScopePath(value.scopePath),
    excludePathPattern: existing?.excludePathPattern?.trim() || null,
    httpConcurrency: github ? null : (existing?.httpConcurrency ?? null),
    browserConcurrency: github ? null : (existing?.browserConcurrency ?? null),
    githubArchiveLimitMb: github ? (existing?.githubArchiveLimitMb ?? null) : null,
    githubMarkdownLimitMb: github ? (existing?.githubMarkdownLimitMb ?? null) : null
  }
}

/** 复用 @loci/shared 的仓库名与主域名推导规则生成简短默认库名。 */
export function inferDefaultName(url: string): string {
  const trimmed = url.trim()
  return parseGithubRepositoryUrl(trimmed)?.repo || deriveSourceName(trimmed)
}
