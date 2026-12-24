import { describe, expect, it, vi } from 'vitest'
import { createOpenApiDocumentProjection, projectOpenApiDocuments } from '../openapi-documents.js'
import { fetchOpenApiTargetDocuments, type OpenApiEntry } from '../openapi.js'
import { inspectSource } from '../source-inspection.js'

const sampleSpec: Record<string, unknown> = {
  openapi: '3.0.1',
  info: {
    title: '示例开放平台',
    version: '1.0.0',
    description: '示例开放平台订单接口'
  },
  tags: [
    { name: '订单管理', description: '订单增删改查' },
    { name: '用户管理', description: '系统用户管理' }
  ],
  paths: {
    '/order/{id}': {
      delete: {
        tags: ['订单管理'],
        summary: '删除订单',
        operationId: 'OrderController_delete',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/ApiResultOrder' }
              }
            }
          }
        }
      }
    },
    '/order/list': {
      get: {
        tags: ['订单管理'],
        summary: '查询订单列表',
        operationId: 'OrderController_list',
        responses: {
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: {
                  type: 'array',
                  items: { $ref: '#/components/schemas/OrderItem' }
                }
              }
            }
          }
        }
      }
    },
    '/user/list': {
      get: {
        tags: ['用户管理'],
        summary: '查询用户列表',
        operationId: 'UserController_list',
        responses: {
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/UserDTO' }
              }
            }
          }
        }
      }
    }
  },
  components: {
    schemas: {
      ApiResultOrder: {
        type: 'object',
        properties: {
          data: { $ref: '#/components/schemas/OrderItem' }
        }
      },
      OrderItem: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          rule: { $ref: '#/components/schemas/OrderRuleNested' },
          // 刻意构造循环引用，确保 BFS 闭包不会死循环。
          self: { $ref: '#/components/schemas/OrderItem' }
        }
      },
      OrderRuleNested: {
        type: 'object',
        properties: {
          rate: { type: 'number' }
        }
      },
      UserDTO: {
        type: 'object',
        properties: {
          username: { type: 'string' }
        }
      }
    }
  }
}

const sampleEntry: OpenApiEntry = {
  url: 'http://192.0.2.10:18080/v3/api-docs/all',
  title: '示例开放平台 · all',
  productTitle: '示例开放平台',
  version: '1.0.0',
  description: '示例开放平台订单接口',
  groupName: 'all',
  document: sampleSpec
}

describe('OpenAPI 两级探测、白名单筛选与递归 $ref 闭包', () => {
  it('按中文 Tag 白名单筛选时自动保留递归引用 DTO 且不混入无关模型', () => {
    const docs = projectOpenApiDocuments([sampleEntry], {
      baseUrl: 'http://192.0.2.10:18080/doc.html',
      includePaths: ['订单管理']
    })
    const paths = docs.map((doc) => doc.relativePath)
    expect(paths).toContain('all/index.md')
    expect(paths).toContain('all/订单管理/OrderController_delete.md')
    expect(paths).toContain('all/订单管理/OrderController_list.md')
    expect(paths).toContain('all/数据模型/ApiResultOrder.md')
    expect(paths).toContain('all/数据模型/OrderItem.md')
    expect(paths).toContain('all/数据模型/OrderRuleNested.md')
    expect(paths.some((path) => path.includes('用户管理'))).toBe(false)
    expect(paths.some((path) => path.includes('UserDTO'))).toBe(false)
  })

  it('使用解码后的 exclude 正则排除用户模块时不会误删订单模块引用的 DTO', () => {
    const docs = projectOpenApiDocuments([sampleEntry], {
      baseUrl: 'http://192.0.2.10:18080/doc.html',
      excludePathPattern: '用户管理|OrderRuleNested'
    })
    const paths = docs.map((doc) => doc.relativePath)
    expect(paths.some((path) => path.includes('用户管理'))).toBe(false)
    expect(paths).toContain('all/订单管理/OrderController_delete.md')
    expect(paths).toContain('all/数据模型/OrderRuleNested.md')
  })

  it('inspectSource 暴露 OpenAPI 全量 Tag、urlHint 与可分页过滤的 itemsPage', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      if (url === 'http://192.0.2.10:18080/v3/api-docs/swagger-config') {
        return Response.json({
          urls: [{ name: 'all', url: '/v3/api-docs/all' }]
        })
      }
      if (url === 'http://192.0.2.10:18080/v3/api-docs/all') {
        return Response.json(sampleSpec)
      }
      return new Response('', { status: 404 })
    })

    const overview = await inspectSource({
      url: 'http://192.0.2.10:18080/doc.html#/all/%E8%AE%A2%E5%8D%95%E7%AE%A1%E7%90%86/OrderController_delete',
      fetch: fetchImpl
    })
    expect(overview.title).toBe('示例开放平台')
    expect(overview.version).toBe('1.0.0')
    expect(overview.openApi?.operationCount).toBe(3)
    expect(overview.openApi?.schemaCount).toBe(4)
    expect(overview.openApi?.tags.map((tag) => ({ name: tag.name, count: tag.count }))).toEqual([
      { name: '订单管理', count: 2 },
      { name: '用户管理', count: 1 }
    ])
    expect(overview.urlHint?.tag).toBe('订单管理')
    expect(overview.urlHint?.operationId).toBe('OrderController_delete')
    expect(overview.urlHint?.matchedPaths).toEqual(['/all/订单管理/OrderController_delete.md'])
    expect(overview.itemsPage).toBeUndefined()

    const withItems = await inspectSource({
      url: 'http://192.0.2.10:18080/doc.html',
      includeItems: true,
      query: 'delete',
      limit: 10,
      fetch: fetchImpl
    })
    expect(withItems.itemsPage?.total).toBe(1)
    expect(withItems.itemsPage?.items[0]).toMatchObject({
      kind: 'operation',
      group: 'all',
      tag: '订单管理',
      method: 'DELETE',
      apiPath: '/order/{id}',
      operationId: 'OrderController_delete'
    })
  })

  it('超过 25 个 Tag 时 inspectSource 返回全量 Tag 与路径分组不截断', () => {
    const paths: Record<string, unknown> = {}
    for (let i = 1; i <= 30; i += 1) {
      paths[`/m${String(i)}`] = {
        get: { tags: [`模块${String(i)}`], operationId: `op_${String(i)}`, responses: {} }
      }
    }
    const projection = createOpenApiDocumentProjection([
      {
        url: 'http://192.0.2.10:18080/v3/api-docs',
        title: 'Big',
        document: { openapi: '3.0.1', info: { title: 'Big' }, paths }
      }
    ])
    expect(projection.summary.tags).toHaveLength(30)
  })

  it('fetchOpenApiTargetDocuments 将 Knife4j hash 深链直接映射为接口及递归依赖模型', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      if (url === 'http://192.0.2.10:18080/v3/api-docs/swagger-config') {
        return Response.json({
          urls: [{ name: 'all', url: '/v3/api-docs/all' }]
        })
      }
      if (url === 'http://192.0.2.10:18080/v3/api-docs/all') {
        return Response.json(sampleSpec)
      }
      return new Response('', { status: 404 })
    })

    const resolved = await fetchOpenApiTargetDocuments(
      'http://192.0.2.10:18080/doc.html#/all/%E8%AE%A2%E5%8D%95%E7%AE%A1%E7%90%86/OrderController_delete',
      '192.0.2.10',
      { fetchImpl }
    )
    expect(resolved).not.toBeNull()
    expect(resolved?.title).toBe('示例开放平台')
    expect(resolved?.matchedPaths).toEqual(['/all/订单管理/OrderController_delete.md'])
    const paths = (resolved?.documents.map((doc) => doc.relativePath) ?? []).filter(
      (path): path is string => typeof path === 'string'
    )
    expect(paths).toContain('all/订单管理/OrderController_delete.md')
    expect(paths).toContain('all/数据模型/ApiResultOrder.md')
    expect(paths).toContain('all/数据模型/OrderItem.md')
    expect(paths).toContain('all/数据模型/OrderRuleNested.md')
    expect(paths.some((path) => path.includes('OrderController_list'))).toBe(false)
    expect(paths.some((path) => path.includes('UserDTO'))).toBe(false)
  })

  it('省略单分组前缀时也能精准匹配接口级路径', () => {
    const docs = projectOpenApiDocuments([sampleEntry], {
      baseUrl: 'http://192.0.2.10:18080/doc.html',
      includePaths: ['/订单管理/OrderController_delete.md']
    })
    const paths = docs.map((doc) => doc.relativePath)
    expect(paths).toContain('all/index.md')
    expect(paths).toContain('all/订单管理/OrderController_delete.md')
    expect(paths).toContain('all/数据模型/ApiResultOrder.md')
    expect(paths.some((path) => path.includes('OrderController_list'))).toBe(false)
  })
})
