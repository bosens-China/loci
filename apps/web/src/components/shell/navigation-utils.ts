/** 解析当前高亮选中的菜单 Key。 */
export function resolveActiveMenuKey(pathname: string): string {
  if (
    pathname === '/' ||
    pathname.startsWith('/documents') ||
    pathname.startsWith('/library') ||
    pathname.startsWith('/sources')
  ) {
    return '/documents'
  }
  for (const route of ['/agents', '/browser', '/settings']) {
    if (pathname === route || pathname.startsWith(`${route}/`)) {
      return route
    }
  }
  return '/documents'
}
