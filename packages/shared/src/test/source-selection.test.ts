import { describe, expect, it } from 'vitest'
import {
  includePathsContain,
  isPathIncluded,
  normalizeIncludePaths,
  parseOpenApiUrlHint
} from '../source-selection.js'

describe('声明式白名单与 OpenAPI 线索解析', () => {
  it('规范化中文、编码和无前导斜杠的白名单路径', () => {
    expect(normalizeIncludePaths(null)).toBeNull()
    expect(normalizeIncludePaths([])).toBeNull()
    expect(
      normalizeIncludePaths([
        '订单管理',
        '/%E8%AE%A2%E5%8D%95%E7%AE%A1%E7%90%86/',
        '/用户管理/create.md',
        '  '
      ])
    ).toEqual(['/订单管理', '/用户管理/create.md'])
    expect(normalizeIncludePaths(['/'])).toBeNull()
    expect(() => normalizeIncludePaths(['//evil.com/path'])).toThrow()
    expect(() => normalizeIncludePaths(['/docs?a=1'])).toThrow()
    expect(() => normalizeIncludePaths(['/docs#hash'])).toThrow()
  })

  it('按路径段、后缀兼容和父子包含匹配白名单', () => {
    const selected = ['/订单管理', '/用户管理/list.md']
    expect(isPathIncluded('/订单管理/OrderController_delete.md', selected)).toBe(true)
    expect(isPathIncluded('/订单管理扩展/foo.md', selected)).toBe(false)
    expect(isPathIncluded('/用户管理/list', selected)).toBe(true)
    expect(isPathIncluded('/用户管理/detail.md', selected)).toBe(false)
    expect(isPathIncluded('/任意路径', null)).toBe(true)

    expect(includePathsContain(null, selected)).toBe(true)
    expect(includePathsContain(selected, null)).toBe(false)
    expect(includePathsContain([...selected, '/商品'], selected)).toBe(true)
    expect(includePathsContain(['/订单管理'], selected)).toBe(false)
    // 目录前缀收窄为同名 .md 文件必须识别为裁剪风险，不能绕过 --yes。
    expect(includePathsContain(['/guide.md'], ['/guide'])).toBe(false)
    expect(includePathsContain(['/guide'], ['/guide.md'])).toBe(true)
    expect(includePathsContain(['/'], ['/guide'])).toBe(true)
    expect(() => normalizeIncludePaths(['/'.repeat(2000)])).toThrow()
    expect(() => normalizeIncludePaths(Array.from({ length: 2001 }, () => ''))).toThrow()
  })

  it('解析 Knife4j/Swagger/Loci OpenAPI hash 深链', () => {
    expect(
      parseOpenApiUrlHint(
        'http://192.0.2.10:18080/doc.html#/all/%E8%AE%A2%E5%8D%95%E7%AE%A1%E7%90%86/OrderController_delete'
      )
    ).toEqual({
      rawHash: '#/all/%E8%AE%A2%E5%8D%95%E7%AE%A1%E7%90%86/OrderController_delete',
      group: 'all',
      tag: '订单管理',
      operationId: 'OrderController_delete',
      segments: ['all', '订单管理', 'OrderController_delete']
    })
    expect(parseOpenApiUrlHint('http://192.0.2.10:18080/doc.html#/all/订单管理')).toEqual({
      rawHash: '#/all/订单管理',
      group: 'all',
      tag: '订单管理',
      segments: ['all', '订单管理']
    })
    expect(
      parseOpenApiUrlHint(
        'http://192.0.2.10:18080/v3/api-docs/all#loci-openapi=%2F%E8%AE%A2%E5%8D%95%E7%AE%A1%E7%90%86%2FOrderController_delete.md'
      )
    ).toEqual({
      rawHash: '#loci-openapi=%2F%E8%AE%A2%E5%8D%95%E7%AE%A1%E7%90%86%2FOrderController_delete.md',
      path: '/订单管理/OrderController_delete.md',
      tag: '订单管理',
      operationId: 'OrderController_delete',
      segments: ['订单管理', 'OrderController_delete.md']
    })
    expect(parseOpenApiUrlHint('https://docs.example.com/guide')).toBeUndefined()
  })
})
