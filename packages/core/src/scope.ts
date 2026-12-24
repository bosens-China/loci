import { decodePathname, normalizeScopePath } from '@loci/shared'

export { normalizeScopePath }

const allowedProtocols = new Set(['http:', 'https:'])

/** 使用路径段边界判断 URL 是否处于文档源的收录范围（同时兼容中文与百分号编码路径）。 */
export function isUrlInScope(input: string, hostname: string, scopePath = '/'): boolean {
  try {
    const url = new URL(input)
    if (!allowedProtocols.has(url.protocol) || url.hostname !== hostname.toLowerCase()) return false
    const scope = normalizeScopePath(scopePath).replace(/\.mdx?$/iu, '') || '/'
    const pathname = decodePathname(url.pathname).replace(/\.mdx?$/iu, '') || '/'
    return scope === '/' || pathname === scope || pathname.startsWith(`${scope}/`)
  } catch {
    return false
  }
}

/** 将仓库内相对路径转为标准化逻辑 URL，供路径排除与目录分组复用。 */
export function toGithubLogicalPathUrl(relativePath: string): string {
  const encoded = relativePath
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  return `https://loci.invalid/${encoded}`
}

/** 按路径段边界判断 GitHub 仓库内文件是否落在指定收录目录下。 */
export function isRepoPathInScope(relativePath: string, scopePath = '/'): boolean {
  const scope = normalizeScopePath(scopePath)
  if (scope === '/') return true
  const pathname = decodePathname(new URL(toGithubLogicalPathUrl(relativePath)).pathname)
  return pathname === scope || pathname.startsWith(`${scope}/`)
}
