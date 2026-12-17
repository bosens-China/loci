/** 顶部主导航支持的核心页面路径。 */
export type ActiveNavRoute = '/documents' | '/agents' | '/settings'

const SECONDARY_ROUTE_LABELS: Readonly<Record<Exclude<ActiveNavRoute, '/documents'>, string>> = {
  '/agents': 'Agent 接入',
  '/settings': '设置与数据'
}

/** 解析当前路径对应的主导航高亮 Key。 */
export function resolveActiveMenuKey(pathname: string): ActiveNavRoute {
  if (
    pathname === '/' ||
    pathname.startsWith('/documents') ||
    pathname.startsWith('/library') ||
    pathname.startsWith('/sources')
  ) {
    return '/documents'
  }
  for (const route of ['/agents', '/settings'] as const) {
    if (pathname === route || pathname.startsWith(`${route}/`)) {
      return route
    }
  }
  return '/documents'
}

/** 处于二级配置页时返回顶部面包屑文案；位于文档主视图时返回 null。 */
export function getSecondaryViewLabel(activeKey: ActiveNavRoute): string | null {
  if (activeKey === '/documents') return null
  return SECONDARY_ROUTE_LABELS[activeKey]
}
