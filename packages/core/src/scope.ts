import { normalizeScopePath } from '@loci/shared'

export { normalizeScopePath }

const allowedProtocols = new Set(['http:', 'https:'])

/** 使用路径段边界判断 URL 是否处于文档源的收录范围。 */
export function isUrlInScope(input: string, hostname: string, scopePath = '/'): boolean {
  try {
    const url = new URL(input)
    if (!allowedProtocols.has(url.protocol) || url.hostname !== hostname.toLowerCase()) return false
    const scope = normalizeScopePath(scopePath).replace(/\.mdx?$/iu, '') || '/'
    const pathname = url.pathname.replace(/\.mdx?$/iu, '') || '/'
    return scope === '/' || pathname === scope || pathname.startsWith(`${scope}/`)
  } catch {
    return false
  }
}
