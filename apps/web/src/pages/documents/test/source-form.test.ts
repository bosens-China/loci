import { describe, expect, it } from 'vitest'
import { inferDefaultName, toSourceInput } from '../source-form'

describe('文档源表单默认命名与提交契约', () => {
  it('按 @loci/shared 主域名与 GitHub 仓库名规则推导默认库名，避免把子路径当作库名', () => {
    expect(inferDefaultName('https://react.dev/learn')).toBe('react')
    expect(inferDefaultName('https://docs.python.org/3/tutorial')).toBe('python')
    expect(inferDefaultName('https://github.com/vuejs/core')).toBe('core')
    expect(inferDefaultName('https://github.com/vuejs/core/tree/main/packages')).toBe('core')
    expect(inferDefaultName('not-a-valid-url')).toBe('')
  })

  it('识别 GitHub 来源时重置网页专属并发与范围，并保留 GitHub 体积上限', () => {
    expect(
      toSourceInput({
        name: '',
        category: '  自定义  ',
        version: ' 5.x ',
        url: 'https://github.com/vuejs/docs',
        scopePath: '/docs',
        excludePathPattern: '^/v1',
        httpConcurrency: 12,
        browserConcurrency: 4,
        githubArchiveLimitMb: 300,
        githubMarkdownLimitMb: 120
      })
    ).toEqual({
      name: 'docs',
      category: '自定义',
      version: '5.x',
      url: 'https://github.com/vuejs/docs',
      kind: 'github',
      mode: 'auto',
      pageLimit: 1000,
      scopePath: '/',
      excludePathPattern: null,
      httpConcurrency: null,
      browserConcurrency: null,
      githubArchiveLimitMb: 300,
      githubMarkdownLimitMb: 120
    })
  })

  it('高级设置尚未挂载时补齐网页抓取默认值', () => {
    expect(
      toSourceInput({
        name: ' 运维平台接口 ',
        url: ' http://10.2.34.132:18080/doc.html#/home ',
        kind: 'web',
        scopePath: '/'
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

  it('保留用户已经设置的网页高级配置并清空 GitHub 专属体积字段', () => {
    expect(
      toSourceInput({
        name: 'Docs',
        url: 'https://example.com/docs',
        kind: 'web',
        mode: 'browser',
        pageLimit: 8000,
        scopePath: '/docs',
        excludePathPattern: ' ^/docs/legacy ',
        httpConcurrency: 24,
        browserConcurrency: 16,
        githubArchiveLimitMb: 500
      })
    ).toMatchObject({
      mode: 'browser',
      pageLimit: 8000,
      scopePath: '/docs',
      excludePathPattern: '^/docs/legacy',
      httpConcurrency: 24,
      browserConcurrency: 16,
      githubArchiveLimitMb: null,
      githubMarkdownLimitMb: null
    })
  })
})
