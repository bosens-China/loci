import { describe, expect, it } from 'vitest'
import { normalizeScopePath, scopePathContains } from '../source-url.js'

describe('文档源收录范围', () => {
  it('按路径段判断收录范围包含关系', () => {
    expect(scopePathContains('/', '/docs')).toBe(true)
    expect(scopePathContains('/docs', '/docs/api')).toBe(true)
    expect(scopePathContains('/docs/', '/docs')).toBe(true)
    expect(scopePathContains('/doc', '/docs')).toBe(false)
    expect(scopePathContains('/docs/api', '/docs')).toBe(false)
    expect(scopePathContains('/docs/sub/..', '/docs/api')).toBe(true)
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
