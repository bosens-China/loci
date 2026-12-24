import { describe, expect, it } from 'vitest'
import type { DocumentSource } from '@loci/shared'
import { toLibraryMetaUpdateInput } from '../library-edit-form'

const baseSource: DocumentSource = {
  id: 'lib-react',
  name: 'React',
  category: '前端',
  version: 'v18',
  url: 'https://react.dev/reference',
  kind: 'web',
  mode: 'browser',
  status: 'healthy',
  pages: 120,
  contentSize: 20480,
  pageLimit: 5000,
  scopePath: '/reference',
  includePaths: ['/订单管理'],
  excludePathPattern: '^/legacy',
  updatedAt: '2026-01-01T00:00:00.000Z',
  lastUpdated: '2026-01-01T00:00:00.000Z',
  httpConcurrency: 12,
  browserConcurrency: 4,
  iconUrl: null,
  githubArchiveLimitMb: null,
  githubMarkdownLimitMb: null,
  githubDefaultBranch: null,
  githubRevision: null,
  resolvedDiscovery: 'pages'
}

describe('文档库元信息编辑契约', () => {
  it('仅更新名称、分类与版本，完整保留原有来源地址与采集配置', () => {
    expect(
      toLibraryMetaUpdateInput(baseSource, {
        name: '  React 官方手册  ',
        category: '  UI 框架  ',
        version: '  v19  '
      })
    ).toEqual({
      name: 'React 官方手册',
      category: 'UI 框架',
      version: 'v19',
      url: 'https://react.dev/reference',
      kind: 'web',
      mode: 'browser',
      pageLimit: 5000,
      scopePath: '/reference',
      includePaths: ['/订单管理'],
      excludePathPattern: '^/legacy',
      httpConcurrency: 12,
      browserConcurrency: 4,
      githubArchiveLimitMb: null,
      githubMarkdownLimitMb: null
    })
  })

  it('分类、版本留空时回退默认值，名称为空时保留原名称', () => {
    expect(
      toLibraryMetaUpdateInput(baseSource, {
        name: '   ',
        category: '',
        version: '  '
      })
    ).toMatchObject({
      name: 'React',
      category: '未分类',
      version: 'latest',
      url: 'https://react.dev/reference',
      scopePath: '/reference',
      includePaths: ['/订单管理'],
      excludePathPattern: '^/legacy'
    })
  })

  it('保留 GitHub 仓库的底层限制参数', () => {
    const githubSource: DocumentSource = {
      ...baseSource,
      kind: 'github',
      url: 'https://github.com/vuejs/core',
      scopePath: '/packages',
      includePaths: null,
      excludePathPattern: null,
      httpConcurrency: null,
      browserConcurrency: null,
      githubArchiveLimitMb: 300,
      githubMarkdownLimitMb: 120
    }
    expect(
      toLibraryMetaUpdateInput(githubSource, {
        name: 'Vue Core',
        category: '框架',
        version: 'main'
      })
    ).toMatchObject({
      kind: 'github',
      url: 'https://github.com/vuejs/core',
      scopePath: '/packages',
      includePaths: null,
      excludePathPattern: null,
      githubArchiveLimitMb: 300,
      githubMarkdownLimitMb: 120
    })
  })
})
