export interface GithubRepository {
  owner: string
  repo: string
  url: string
  identity: string
}

const githubHostname = 'github.com'
const invalidRepositorySegments = new Set([
  'collections',
  'events',
  'explore',
  'features',
  'issues',
  'marketplace',
  'new',
  'notifications',
  'orgs',
  'pulls',
  'search',
  'settings',
  'sponsors',
  'topics',
  'trending'
])

/** 从任意仓库内 GitHub URL 解析公开仓库身份，并统一回到仓库首页。 */
export function parseGithubRepositoryUrl(input: string): GithubRepository | null {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  if (url.hostname.toLowerCase() !== githubHostname) return null
  const segments = url.pathname.split('/').filter(Boolean)
  if (segments.length < 2) return null
  const owner = segments[0]!
  const repo = segments[1]!.replace(/\.git$/i, '')
  if (!owner || !repo || invalidRepositorySegments.has(owner.toLowerCase())) return null
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) return null
  const canonicalUrl = `https://${githubHostname}/${owner}/${repo}`
  return {
    owner,
    repo,
    url: canonicalUrl,
    identity: `github:${owner.toLowerCase()}/${repo.toLowerCase()}`
  }
}

export function isGithubRepositoryUrl(input: string): boolean {
  return parseGithubRepositoryUrl(input) !== null
}

/** 从 GitHub `/tree/<ref>/<subpath>` 或 `/blob/<ref>/<subpath>` URL 推导仓库内目录范围。 */
export function extractGithubUrlScopePath(input: string): string {
  if (!parseGithubRepositoryUrl(input)) return '/'
  let url: URL
  try {
    url = new URL(input)
  } catch {
    return '/'
  }
  const segments = url.pathname.split('/').filter(Boolean)
  if (segments.length < 5) return '/'
  const mode = segments[2]?.toLowerCase()
  if (mode !== 'tree' && mode !== 'blob') return '/'
  const subpathSegments = mode === 'blob' ? segments.slice(4, -1) : segments.slice(4)
  if (!subpathSegments.length) return '/'
  return normalizeGithubScopePath(`/${subpathSegments.join('/')}`)
}

/** 按收录目录生成 GitHub 文档源身份；根目录保持 `github:owner/repo` 以兼容既有库与备份。 */
export function formatGithubSourceIdentity(
  repository: Pick<GithubRepository, 'identity'>,
  scopePath = '/'
): string {
  const normalized = normalizeGithubScopePath(scopePath)
  return normalized === '/' ? repository.identity : `${repository.identity}:${normalized}`
}

function normalizeGithubScopePath(input: string): string {
  const value = input.trim() || '/'
  if (!value.startsWith('/') || value.startsWith('//') || /[?#]/u.test(value)) {
    throw new Error('收录范围必须是站点内路径')
  }
  const pathname = new URL(value, 'https://loci.invalid').pathname.replace(/\/+/gu, '/')
  return pathname === '/' ? '/' : pathname.replace(/\/+$/u, '')
}
