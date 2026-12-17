import { describe, expect, it } from 'vitest'
import { getSecondaryViewLabel, resolveActiveMenuKey } from '@/components/shell/navigation-utils'
import { Route as IndexRoute } from '@/routes/_app.index'
import { Route as LibraryRoute } from '@/routes/_app.library'
import { Route as SourcesRoute } from '@/routes/_app.sources'
import { canonicalDocumentSearch, parseDocumentSearch } from '@/routing'

describe('Web 路由兼容性与导航状态', () => {
  it('把 Router 解析后的基础值恢复为文档工作区字符串', () => {
    expect(
      parseDocumentSearch({ source: 42, doc: true, q: ['ignored'], document: 'legacy' })
    ).toEqual({ source: '42', doc: 'true', q: undefined, document: 'legacy' })
  })

  it('规范化旧 document 参数并优先保留 doc', () => {
    expect(canonicalDocumentSearch({ source: 'source', document: 'legacy', q: '' })).toEqual({
      source: 'source',
      doc: 'legacy'
    })
    expect(canonicalDocumentSearch({ doc: 'current', document: 'legacy' })).toEqual({
      doc: 'current'
    })
  })

  it('顶栏导航只识别文档库、Agent 接入与设置与数据，移除已删除的 /browser 路由', () => {
    expect(resolveActiveMenuKey('/')).toBe('/documents')
    expect(resolveActiveMenuKey('/documents')).toBe('/documents')
    expect(resolveActiveMenuKey('/library')).toBe('/documents')
    expect(resolveActiveMenuKey('/sources')).toBe('/documents')
    expect(resolveActiveMenuKey('/agents')).toBe('/agents')
    expect(resolveActiveMenuKey('/settings')).toBe('/settings')
    expect(resolveActiveMenuKey('/browser')).toBe('/documents')

    expect(getSecondaryViewLabel('/documents')).toBeNull()
    expect(getSecondaryViewLabel('/agents')).toBe('Agent 接入')
    expect(getSecondaryViewLabel('/settings')).toBe('设置与数据')
  })

  it.each([
    ['/', IndexRoute],
    ['/library', LibraryRoute],
    ['/sources', SourcesRoute]
  ])('旧入口 %s 重定向到 /documents 时保留并规范化查询参数', (_path, route) => {
    let thrown: unknown
    try {
      const beforeLoad = route.options.beforeLoad as (ctx: {
        location: { search: Record<string, unknown> }
      }) => void
      beforeLoad({
        location: {
          search: { source: 'lib-react', document: 'doc-hooks', q: 'useEffect' }
        }
      })
    } catch (error) {
      thrown = error
    }

    expect(thrown).toBeDefined()
    const redirectObj = (thrown as { options?: Record<string, unknown> }).options ?? thrown
    expect(redirectObj).toMatchObject({
      to: '/documents',
      search: {
        source: 'lib-react',
        doc: 'doc-hooks',
        q: 'useEffect'
      }
    })
  })
})
