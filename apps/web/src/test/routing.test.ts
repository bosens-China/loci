import { describe, expect, it } from 'vitest'
import { Route as IndexRoute } from '@/routes/_app.index'
import { Route as LibraryRoute } from '@/routes/_app.library'
import { Route as SourcesRoute } from '@/routes/_app.sources'
import { canonicalDocumentSearch, parseDocumentSearch } from '@/routing'

describe('Web 路由兼容性', () => {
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
