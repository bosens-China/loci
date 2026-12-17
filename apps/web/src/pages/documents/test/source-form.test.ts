import { describe, expect, it } from 'vitest'
import {
  buildScopePathOptions,
  inferDefaultName,
  inferGithubDefaultScopePath,
  toSourceInput,
  validateScopePathField
} from '../source-form'

describe('文档源表单默认命名、收录路径与提交契约', () => {
  it('按 @loci/shared 主域名与 GitHub 仓库名规则推导默认库名，避免把子路径当作库名', () => {
    expect(inferDefaultName('https://react.dev/learn')).toBe('react')
    expect(inferDefaultName('https://docs.python.org/3/tutorial')).toBe('python')
    expect(inferDefaultName('https://github.com/vuejs/core')).toBe('core')
    expect(inferDefaultName('https://github.com/vuejs/core/tree/main/packages')).toBe('core')
    expect(inferDefaultName('not-a-valid-url')).toBe('')
  })

  it('新建 GitHub 与网页文档库均支持 scopePath，并填充默认底层参数', () => {
    expect(
      toSourceInput({
        name: '',
        category: '  自定义  ',
        version: ' 5.x ',
        url: 'https://github.com/vuejs/docs',
        scopePath: '/docs/'
      })
    ).toEqual({
      name: 'docs',
      category: '自定义',
      version: '5.x',
      url: 'https://github.com/vuejs/docs',
      kind: 'github',
      mode: 'auto',
      pageLimit: 1000,
      scopePath: '/docs',
      excludePathPattern: null,
      httpConcurrency: null,
      browserConcurrency: null,
      githubArchiveLimitMb: null,
      githubMarkdownLimitMb: null
    })

    expect(
      toSourceInput({
        name: ' 运维平台接口 ',
        url: ' http://10.2.34.132:18080/doc.html#/home ',
        scopePath: ''
      })
    ).toEqual({
      name: '运维平台接口',
      category: '未分类',
      version: 'latest',
      url: 'http://10.2.34.132:18080/doc.html#/home',
      kind: 'web',
      mode: 'auto',
      pageLimit: 1000,
      scopePath: '/',
      excludePathPattern: null,
      httpConcurrency: null,
      browserConcurrency: null,
      githubArchiveLimitMb: null,
      githubMarkdownLimitMb: null
    })
  })

  it('编辑已有文档库时不暴露机械旋钮，同时完整保留原有底层抓取字段', () => {
    expect(
      toSourceInput(
        {
          name: 'Docs',
          category: '前端',
          version: 'v2',
          url: 'https://example.com/docs',
          scopePath: '/docs/v2'
        },
        {
          mode: 'browser',
          pageLimit: 8000,
          excludePathPattern: ' ^/docs/legacy ',
          httpConcurrency: 24,
          browserConcurrency: 16,
          githubArchiveLimitMb: 500
        }
      )
    ).toMatchObject({
      kind: 'web',
      mode: 'browser',
      pageLimit: 8000,
      scopePath: '/docs/v2',
      excludePathPattern: '^/docs/legacy',
      httpConcurrency: 24,
      browserConcurrency: 16,
      githubArchiveLimitMb: null,
      githubMarkdownLimitMb: null
    })

    expect(
      toSourceInput(
        {
          name: 'Core',
          url: 'https://github.com/vuejs/core',
          scopePath: '/packages/reactivity'
        },
        {
          mode: 'http',
          pageLimit: 2500,
          excludePathPattern: '^/tests',
          httpConcurrency: 12,
          browserConcurrency: 4,
          githubArchiveLimitMb: 300,
          githubMarkdownLimitMb: 120
        }
      )
    ).toMatchObject({
      kind: 'github',
      mode: 'auto',
      pageLimit: 2500,
      scopePath: '/packages/reactivity',
      excludePathPattern: '^/tests',
      httpConcurrency: null,
      browserConcurrency: null,
      githubArchiveLimitMb: 300,
      githubMarkdownLimitMb: 120
    })
  })

  it('为文档站和 GitHub 链接生成收录路径候选项，并合并探测结果且去重', () => {
    const webOptions = buildScopePathOptions('https://react.dev/reference/react', {
      pathGroups: [
        { path: '/reference', pages: 80 },
        { path: '/learn', pages: 40 }
      ]
    })
    expect(webOptions.map((item) => item.value)).toEqual([
      '/',
      '/reference',
      '/reference/react',
      '/learn'
    ])

    const githubUrl = 'https://github.com/vuejs/core/tree/main/packages/reactivity'
    expect(inferGithubDefaultScopePath(githubUrl)).toBe('/packages/reactivity')
    expect(
      buildScopePathOptions(githubUrl, {
        pathGroups: [
          { path: '/packages/reactivity', pages: 12 },
          { path: '/docs', pages: 18 }
        ]
      }).map((item) => item.value)
    ).toEqual(['/', '/packages', '/packages/reactivity', '/docs'])
  })

  it('校验收录路径格式：允许留空与合法路径，拦截非法输入', () => {
    expect(validateScopePathField('')).toBeNull()
    expect(validateScopePathField(undefined)).toBeNull()
    expect(validateScopePathField('/')).toBeNull()
    expect(validateScopePathField('/docs/guide')).toBeNull()

    expect(validateScopePathField('docs')).not.toBeNull()
    expect(validateScopePathField('//evil.com')).not.toBeNull()
    expect(validateScopePathField('/docs?tab=1')).not.toBeNull()
    expect(validateScopePathField('/docs#top')).not.toBeNull()
  })
})
