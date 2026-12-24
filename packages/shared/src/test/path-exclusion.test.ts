import { describe, expect, it } from 'vitest'
import {
  combineExcludePatterns,
  createPathExclusionMatcher,
  isPathExcluded,
  normalizeExcludePathPattern
} from '../path-exclusion.js'

describe('路径排除正则', () => {
  it('空值关闭规则且只匹配 pathname', () => {
    expect(normalizeExcludePathPattern('  ')).toBeNull()
    const matches = createPathExclusionMatcher('^/(zh|de)(?:/|$)')
    expect(matches?.('https://docs.example.com/zh/guide?next=/en')).toBe(true)
    expect(matches?.('https://docs.example.com/en/guide?next=/zh')).toBe(false)
  })

  it('拒绝无效、过长或存在回溯风险的嵌套量词正则', () => {
    expect(() => normalizeExcludePathPattern('[')).toThrow()
    expect(() => normalizeExcludePathPattern('a'.repeat(501))).toThrow()
    expect(() => normalizeExcludePathPattern('(a+)+')).toThrow()
    expect(() => normalizeExcludePathPattern('(.*)+')).toThrow()
    expect(() => normalizeExcludePathPattern('(foo)\\1+')).toThrow()
  })

  it('支持关键词式路径匹配与解码后的中文路径匹配', () => {
    expect(isPathExcluded('https://docs.example.com/reference/private-api', 'private')).toBe(true)
    const encodedUrl = 'http://192.0.2.10:18080/%E8%AE%A2%E5%8D%95%E7%AE%A1%E7%90%86/delete.md'
    expect(isPathExcluded(encodedUrl, '订单管理')).toBe(true)
    expect(isPathExcluded(encodedUrl, '%E8%AE%A2%E5%8D%95%E7%AE%A1%E7%90%86')).toBe(true)
    expect(isPathExcluded(encodedUrl, '用户管理')).toBe(false)
    expect(isPathExcluded('not-a-valid-url', 'foo')).toBe(true)
  })

  it('合并可重复普通路径、文件扩展名路径、中文路径与原始正则，并拦截 ReDoS 与超长规则', () => {
    expect(combineExcludePatterns([])).toBeNull()
    expect(combineExcludePatterns(['', '   '])).toBeNull()

    const combined = combineExcludePatterns([
      '/style-guide/',
      '/about',
      '/style-guide',
      '/style-guide.md',
      '/all/订单管理',
      'private'
    ])
    expect(combined).toBe(
      '(?:^/style-guide(?:/|$))|(?:^/about(?:/|$))|(?:^/style-guide\\.md$)|(?:^/all/订单管理(?:/|$))|(?:private)'
    )
    const match = createPathExclusionMatcher(combined)
    expect(match?.('https://vuejs.org/style-guide')).toBe(true)
    expect(match?.('https://vuejs.org/style-guide/rules')).toBe(true)
    expect(match?.('https://vuejs.org/style-guide-v2')).toBe(false)
    expect(match?.('https://vuejs.org/about/team')).toBe(true)
    expect(match?.('https://vuejs.org/style-guide.md')).toBe(true)
    expect(match?.('https://vuejs.org/style-guide.md/extra')).toBe(false)
    expect(
      match?.('http://192.0.2.10:18080/all/%E8%AE%A2%E5%8D%95%E7%AE%A1%E7%90%86/delete.md')
    ).toBe(true)
    expect(match?.('https://vuejs.org/guide/private-api')).toBe(true)
    expect(match?.('https://vuejs.org/guide/essentials')).toBe(false)

    // 单条带版本号目录不被误判为文件扩展名，正则原样透传
    expect(combineExcludePatterns(['/api/v1.0'])).toBe('^/api/v1\\.0(?:/|$)')
    expect(combineExcludePatterns(['/guide/.*'])).toBe('/guide/.*')
    expect(combineExcludePatterns(['^/(zh|de)(?:/|$)'])).toBe('^/(zh|de)(?:/|$)')

    expect(() => combineExcludePatterns(['/about', '(a+)+'])).toThrow('回溯')
    expect(() => combineExcludePatterns(['a(', ')b'])).toThrow('格式无效')
    expect(() => combineExcludePatterns([`/${'a'.repeat(500)}`])).toThrow('不能超过')
  })
})
