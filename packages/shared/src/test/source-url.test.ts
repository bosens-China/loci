import { describe, expect, it } from 'vitest'
import { getSourceScopeOptions, normalizeScopePath, scopePathContains } from '../source-url.js'

describe('文档源收录范围', () => {
  it('按路径段判断收录范围包含关系', () => {
    expect(scopePathContains('/', '/docs')).toBe(true)
    expect(scopePathContains('/docs', '/docs/api')).toBe(true)
    expect(scopePathContains('/docs/', '/docs')).toBe(true)
    expect(scopePathContains('/doc', '/docs')).toBe(false)
    expect(scopePathContains('/docs/api', '/docs')).toBe(false)
    expect(scopePathContains('/docs/sub/..', '/docs/api')).toBe(true)
  })

  it('为普通站点和 GitHub 仓库生成离散收录目录选项', () => {
    expect(getSourceScopeOptions('https://docs.example.com/docs/api')).toEqual([
      { label: '整个站点', value: '/' },
      { label: '/docs', value: '/docs' },
      { label: '/docs/api', value: '/docs/api' }
    ])
    expect(getSourceScopeOptions('https://github.com/vuejs/docs/tree/main/docs/guide')).toEqual([
      { label: '整个仓库', value: '/' },
      { label: '/docs', value: '/docs' },
      { label: '/docs/guide', value: '/docs/guide' }
    ])
  })

  it('拒绝协议相对路径、查询参数与锚点，并规范化多余斜杠', () => {
    expect(normalizeScopePath('/docs//api/')).toBe('/docs/api')
    expect(normalizeScopePath('   ')).toBe('/')
    expect(() => normalizeScopePath('//docs')).toThrow()
    expect(() => normalizeScopePath('//')).toThrow()
    expect(() => normalizeScopePath('docs')).toThrow()
    expect(() => normalizeScopePath('/docs?a=1')).toThrow()
    expect(() => normalizeScopePath('/docs#top')).toThrow()
  })
})
