import { describe, expect, it } from 'vitest'
import { getSecondaryViewLabel, resolveActiveMenuKey } from '@/components/shell/navigation-utils'
import { Route as IndexRoute } from '@/routes/_app.index'
import { canonicalDocumentSearch, parseDocumentSearch } from '@/routing'

describe('Web 路由解析与导航状态', () => {
  it('把 Router 解析后的基础值恢复为文档工作区字符串', () => {
    expect(
      parseDocumentSearch({ source: 42, doc: true, q: ['ignored'], document: 'legacy' })
    ).toEqual({ source: '42', doc: 'true', q: undefined })
  })

  it('清理空查询字段并忽略旧 document 参数', () => {
    expect(canonicalDocumentSearch({ source: 'source', doc: '', q: 'hooks' })).toEqual({
      source: 'source',
      q: 'hooks'
    })
    expect(
      canonicalDocumentSearch(parseDocumentSearch({ source: 'source', document: 'legacy' }))
    ).toEqual({ source: 'source' })
  })

  it('顶栏导航只识别文档库、Agent 接入与设置与数据，未知路径回退到 /documents', () => {
    expect(resolveActiveMenuKey('/')).toBe('/documents')
    expect(resolveActiveMenuKey('/documents')).toBe('/documents')
    expect(resolveActiveMenuKey('/agents')).toBe('/agents')
    expect(resolveActiveMenuKey('/settings')).toBe('/settings')
    expect(resolveActiveMenuKey('/library')).toBe('/documents')
    expect(resolveActiveMenuKey('/sources')).toBe('/documents')
    expect(resolveActiveMenuKey('/browser')).toBe('/documents')

    expect(getSecondaryViewLabel('/documents')).toBeNull()
    expect(getSecondaryViewLabel('/agents')).toBe('Agent 接入')
    expect(getSecondaryViewLabel('/settings')).toBe('设置与数据')
  })

  it('根入口 / 重定向到 /documents 时保留规范查询参数', () => {
    let thrown: unknown
    try {
      const beforeLoad = IndexRoute.options.beforeLoad as (ctx: {
        location: { search: Record<string, unknown> }
      }) => void
      beforeLoad({
        location: {
          search: { source: 'lib-react', doc: 'doc-hooks', q: 'useEffect' }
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
