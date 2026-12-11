import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import type { LibrarySummary } from '@loci/shared'
import { LocalLibraryCardItem } from '../LocalLibraryCardItem'
import {
  filterLocalLibrarySources,
  findRelatedVersionLibraries,
  getWritableLibraryIds
} from '../library-filter'

function createSummary(
  input: Pick<LibrarySummary, 'id' | 'name' | 'url' | 'kind'> & Partial<LibrarySummary>
): LibrarySummary {
  return {
    category: '未分类',
    version: 'latest',
    mode: 'auto',
    status: 'healthy',
    pages: 0,
    pageCount: 10,
    languages: ['TypeScript'],
    contentSize: 0,
    pageLimit: 1000,
    scopePath: '/',
    excludePathPattern: null,
    readOnly: false,
    updatedAt: '',
    lastUpdated: '',
    httpConcurrency: null,
    browserConcurrency: null,
    iconUrl: null,
    githubArchiveLimitMb: null,
    githubMarkdownLimitMb: null,
    githubDefaultBranch: null,
    githubRevision: null,
    resolvedDiscovery: 'pages',
    ...input
  }
}

const mockSources: LibrarySummary[] = [
  createSummary({
    id: 'src-1',
    category: '后端',
    name: 'Hono 官方文档',
    url: 'https://hono.dev/docs',
    kind: 'web'
  }),
  createSummary({
    id: 'src-2',
    name: 'honojs/hono',
    url: 'https://github.com/honojs/hono',
    kind: 'github'
  }),
  createSummary({
    id: 'src-3',
    name: 'React 官方教程',
    url: 'https://react.dev/learn',
    version: 'v18',
    kind: 'web'
  }),
  createSummary({
    id: 'src-4',
    name: 'React 官方教程',
    url: 'https://react.dev/learn',
    version: 'v19',
    kind: 'web'
  })
]

describe('本地文档库过滤', () => {
  it('支持类型、分类、版本号与关键词多维度组合过滤', () => {
    const rows = filterLocalLibrarySources(mockSources, {
      kind: 'web',
      category: '后端',
      keyword: 'HONO'
    })
    expect(rows.map(({ id }) => id)).toEqual(['src-1'])

    expect(
      filterLocalLibrarySources(mockSources, { kind: 'all', keyword: 'v19' }).map(({ id }) => id)
    ).toEqual(['src-4'])

    expect(filterLocalLibrarySources(mockSources, { kind: 'github', keyword: 'react' })).toEqual([])
  })

  it('聚合同名或同来源的多个版本供阅读工作台切换', () => {
    const related = findRelatedVersionLibraries(mockSources, mockSources[3]!)
    expect(related.map((item) => `${item.id}:${item.version}`)).toEqual(['src-4:v19', 'src-3:v18'])
  })

  it('旧版只读快照过滤掉批量更新目标，并在卡片中隐藏更新与配置写操作', () => {
    const readOnlySnapshot = createSummary({
      id: 'legacy-cloud-1',
      name: '旧版快照库',
      url: 'https://legacy.example.com/docs',
      kind: 'web',
      readOnly: true
    })
    expect(getWritableLibraryIds([mockSources[0]!, readOnlySnapshot, mockSources[1]!])).toEqual([
      'src-1',
      'src-2'
    ])

    const client = new QueryClient()
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(LocalLibraryCardItem, {
          library: readOnlySnapshot,
          isSelected: false,
          selectMode: false,
          onSelectCard: () => {},
          onToggleSelect: () => {},
          onEdit: () => {}
        })
      )
    )
    expect(html).toContain('删除')
    expect(html).not.toContain('>更新<')
    expect(html).not.toContain('>配置<')
  })
})
