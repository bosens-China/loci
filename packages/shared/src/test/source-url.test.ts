import { describe, expect, it } from 'vitest'
import {
  cleanAutoSourceTitle,
  deriveSourceName,
  extractWebUrlScopePath,
  getSourceScopeOptions,
  normalizeScopePath,
  scopePathContains
} from '../source-url.js'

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

  it('派生默认名称时保留完整 IPv4/IPv6 并忽略常见文档子域名', () => {
    expect(deriveSourceName('http://192.0.2.10:18080/doc.html')).toBe('192.0.2.10')
    expect(deriveSourceName('http://[::1]:8080/doc.html')).toBe('[::1]')
    expect(deriveSourceName('https://docs.example.com/guide')).toBe('example')
    expect(deriveSourceName('https://api.acme.dev/v1')).toBe('acme')
  })

  it('从普通网页 URL 推导目录收敛路径并跳过 OpenAPI 入口页', () => {
    expect(extractWebUrlScopePath('https://nodejs.org/api/')).toBe('/api')
    expect(extractWebUrlScopePath('https://eslint.org/docs/latest/')).toBe('/docs/latest')
    expect(extractWebUrlScopePath('https://git-scm.com/docs')).toBe('/docs')
    expect(extractWebUrlScopePath('https://sqlite.org/fts5.html')).toBe('/')
    expect(extractWebUrlScopePath('https://example.com/api/fs.html')).toBe('/api')
    expect(extractWebUrlScopePath('http://192.0.2.10:18080/doc.html#/all/tag')).toBe('/')
    expect(extractWebUrlScopePath('https://example.com/api/swagger-ui/index.html')).toBe('/')
  })

  it('轻量清洗自动提取的文档库标题且保留有意义的短标题', () => {
    expect(cleanAutoSourceTitle('FastAPI - FastAPI')).toBe('FastAPI')
    expect(cleanAutoSourceTitle('Intro | Zod')).toBe('Zod')
    expect(cleanAutoSourceTitle('Hono - Web framework built on Web Standards')).toBe('Hono')
    expect(cleanAutoSourceTitle('SQLite FTS5 Extension')).toBe('SQLite FTS5 Extension')
    expect(cleanAutoSourceTitle('Loci - 本地文档工具')).toBe('Loci - 本地文档工具')
    expect(cleanAutoSourceTitle('Vue.js - The Progressive JavaScript Framework | Vue.js')).toBe(
      'Vue.js'
    )
  })
})
