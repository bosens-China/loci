import { createServer } from 'node:http'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { cliFixture } from './fixture.js'

const cli = cliFixture()

function createKnife4jTestServer() {
  const spec = {
    openapi: '3.0.1',
    info: {
      title: '智能测试平台',
      version: '2.1.0',
      description: '用于验证 Agent-First 发现与白名单筛选'
    },
    tags: [
      { name: '订单管理', description: '订单增删改查' },
      { name: '无关模块', description: '不应被白名单收录' }
    ],
    paths: {
      '/order/delete': {
        delete: {
          tags: ['订单管理'],
          summary: '删除订单',
          operationId: 'OrderController_delete',
          requestBody: {
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/DeleteOrderReq' }
              }
            }
          },
          responses: { '200': { description: 'ok' } }
        }
      },
      '/other/ping': {
        get: {
          tags: ['无关模块'],
          summary: '探测接口',
          operationId: 'OtherController_ping',
          responses: {
            '200': {
              description: 'ok',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/UnrelatedModel' }
                }
              }
            }
          }
        }
      }
    },
    components: {
      schemas: {
        DeleteOrderReq: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            reason: { $ref: '#/components/schemas/DeleteReason' }
          }
        },
        DeleteReason: {
          type: 'object',
          properties: {
            code: { type: 'string' }
          }
        },
        UnrelatedModel: {
          type: 'object',
          properties: {
            foo: { type: 'string' }
          }
        }
      }
    }
  }

  return createServer((req, res) => {
    const pathname = (req.url ?? '/').split('?')[0]
    if (pathname === '/doc.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(
        '<!doctype html><html><head><title>Knife4j</title></head><body><div id="app"></div></body></html>'
      )
      return
    }
    if (pathname === '/v3/api-docs/swagger-config') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ urls: [{ name: 'all', url: '/v3/api-docs/all' }] }))
      return
    }
    if (pathname === '/v3/api-docs/all' || pathname === '/v3/api-docs') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(spec))
      return
    }
    res.writeHead(404).end()
  })
}

it('loci inspect 输出概览、OpenAPI Tag、hash 线索与分页候选条目', async () => {
  const server = createKnife4jTestServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('测试监听失败')
  const base = `http://127.0.0.1:${address.port}/doc.html`
  const deepLink = `${base}#/all/${encodeURIComponent('订单管理')}/OrderController_delete`

  try {
    const overview = await cli.json<{
      title?: string
      version?: string
      discovery: string
      pathGroups?: unknown
      urlHint?: { group?: string; tag?: string; operationId?: string; matchedPaths: string[] }
      openApi?: { tags?: Array<{ name: string; count: number }>; schemaCount: number }
      itemsPage?: unknown
    }>('inspect', deepLink)
    expect(overview).toMatchObject({
      title: '智能测试平台',
      version: '2.1.0',
      discovery: 'openapi',
      urlHint: {
        group: 'all',
        tag: '订单管理',
        operationId: 'OrderController_delete',
        matchedPaths: expect.arrayContaining(['/all/订单管理/OrderController_delete.md'])
      },
      openApi: {
        schemaCount: 3,
        tags: expect.arrayContaining([
          expect.objectContaining({ name: '订单管理', count: 1 }),
          expect.objectContaining({ name: '无关模块', count: 1 })
        ])
      }
    })
    expect(overview.pathGroups).toBeUndefined()
    expect(overview.itemsPage).toBeUndefined()
    await expect(cli.json('inspect', base, '--scope', '/all')).rejects.toThrow()

    const items = await cli.json<{
      includePaths?: string[]
      pathGroups?: unknown
      openApi?: { tags?: unknown; tagCount?: number }
      itemsPage?: {
        total: number
        offset: number
        limit: number
        items: Array<{ path: string; operationId?: string }>
      }
    }>(
      'inspect',
      base,
      '--select',
      '订单管理',
      '--items',
      '--query',
      'OrderController',
      '--limit',
      '1',
      '--offset',
      '0'
    )
    expect(items.includePaths).toEqual(['/订单管理'])
    expect(items.pathGroups).toBeUndefined()
    expect(items.openApi?.tags).toBeUndefined()
    expect(items.openApi?.tagCount).toBe(2)
    expect(items.itemsPage).toMatchObject({
      total: 1,
      offset: 0,
      limit: 1,
      items: [
        {
          path: '/all/订单管理/OrderController_delete.md',
          operationId: 'OrderController_delete'
        }
      ]
    })

    const emptyItemsText = await cli.text('inspect', base, '--items', '--query', 'NO_SUCH_ITEM_XYZ')
    expect(emptyItemsText).toContain('候选条目（共 0 条）')
    expect(emptyItemsText).not.toContain('1-0')

    const textOutput = await cli.text('inspect', deepLink, '--items', '--query', '删除')
    expect(textOutput).toContain('智能测试平台')
    expect(textOutput).toContain('订单管理')
    expect(textOutput).toContain('OrderController_delete')
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}, 20000)

it('fetch 支持 --select、--select-file、自动标题命名、递归 $ref 闭包与 hash 深链精确抓取', async () => {
  const server = createKnife4jTestServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('测试监听失败')
  const base = `http://127.0.0.1:${address.port}/doc.html`
  const deepLink = `${base}#/all/${encodeURIComponent('订单管理')}/OrderController_delete`

  try {
    // 互斥、不存在文件与空文件校验
    await expect(cli.json('fetch', base, '--select', '订单管理', '--clear-select')).rejects.toThrow(
      '--clear-select'
    )
    await expect(
      cli.json('fetch', base, '--exclude', '/style-guide', '--clear-exclude')
    ).rejects.toThrow('--clear-exclude')
    await expect(cli.json('inspect', base, '--exclude', '(a+)+')).rejects.toThrow('回溯')

    // 可重复 --exclude 路径（含中文与扩展名路径）与原始正则在 inspect 中生效（排除 2 条接口，保留概览与 3 个未排除模型）
    const excludedByPaths = await cli.json<{
      excludedPages: number
      estimatedPages: number
    }>('inspect', base, '--exclude', '/all/订单管理', '--exclude', '/all/无关模块')
    expect(excludedByPaths).toMatchObject({ excludedPages: 2, estimatedPages: 4 })
    const excludedByFile = await cli.json<{ excludedPages: number }>(
      'inspect',
      base,
      '--exclude',
      '/all/订单管理/OrderController_delete.md'
    )
    expect(excludedByFile.excludedPages).toBe(1)
    const excludedByRegex = await cli.json<{ excludedPages: number }>(
      'inspect',
      base,
      '--exclude',
      'OtherController_ping'
    )
    expect(excludedByRegex.excludedPages).toBe(1)
    await expect(cli.json('fetch', base, '--pages', '--select', '订单管理')).rejects.toThrow(
      '--pages'
    )
    await expect(
      cli.json('fetch', base, '--select-file', join(cli.root(), 'missing-select.txt'))
    ).rejects.toThrow('无法读取白名单文件')
    const emptyFile = join(cli.root(), 'empty.txt')
    writeFileSync(emptyFile, '# 注释\n\n   \n')
    await expect(cli.json('fetch', base, '--select-file', emptyFile)).rejects.toThrow('为空')
    const oversizedFile = join(cli.root(), 'oversized.txt')
    writeFileSync(oversizedFile, 'a'.repeat(2 * 1024 * 1024 + 1))
    await expect(cli.json('fetch', base, '--select-file', oversizedFile)).rejects.toThrow(
      '超过上限'
    )

    // 使用 --select-file 按可读 Tag 白名单抓取，省略 --name 自动使用 OpenAPI info.title
    const listFile = join(cli.root(), 'select.txt')
    writeFileSync(listFile, '# 仅收录订单管理\n\n订单管理\n')
    const fetched = await cli.json<
      { libraryId: string; name: string; status: string; succeeded: number }[]
    >('fetch', base, '--select-file', listFile, '--wait')
    expect(fetched).toMatchObject([{ name: '智能测试平台', status: 'completed' }])
    const libs =
      await cli.json<Array<{ id: string; name: string; includePaths?: string[] }>>('list')
    expect(libs).toMatchObject([
      {
        id: fetched[0]!.libraryId,
        name: '智能测试平台',
        includePaths: ['/订单管理']
      }
    ])
    expect('readOnly' in libs[0]!).toBe(false)
    expect(await cli.text('list')).toContain('白名单 1 项')

    const docs = await cli.json<Array<{ path: string }>>('list', fetched[0]!.libraryId)
    const paths = docs.map((d) => d.path)
    expect(paths).toContain('/all/订单管理/OrderController_delete.md')
    expect(paths).toContain('/all/数据模型/DeleteOrderReq.md')
    expect(paths).toContain('/all/数据模型/DeleteReason.md')
    expect(paths).not.toContain('/all/无关模块/OtherController_ping.md')
    expect(paths).not.toContain('/all/数据模型/UnrelatedModel.md')

    // 传入 Knife4j hash 深链并带 --pages 精确抓取单个接口及依赖模型
    const libId = fetched[0]!.libraryId
    await cli.json('delete', libId, '--yes')
    // 人类终端模式下 OpenAPI --wait 进度会解码中文 hash 路径并输出真实库名
    const stderrChunks: string[] = []
    const origStderrWrite = process.stderr.write.bind(process.stderr)
    process.stderr.write = ((chunk: string | Uint8Array) => {
      stderrChunks.push(String(chunk))
      return true
    }) as typeof process.stderr.write
    try {
      const textFetched = await cli.text('fetch', deepLink, '--pages', '--wait')
      expect(textFetched).toContain('智能测试平台')
      expect(textFetched).toContain('completed')
    } finally {
      process.stderr.write = origStderrWrite
    }
    const stderrText = stderrChunks.join('')
    if (stderrText.includes('#loci-openapi=')) {
      expect(stderrText).toContain('订单管理')
      expect(stderrText).not.toContain('%E8%AE%A2')
    }
    const [deepLib] = await cli.json<Array<{ id: string }>>('list')
    const deepDocs = await cli.json<Array<{ path: string }>>('list', deepLib!.id)
    const deepPaths = deepDocs.map((d) => d.path)
    expect(deepPaths).toContain('/all/订单管理/OrderController_delete.md')
    expect(deepPaths).toContain('/all/数据模型/DeleteOrderReq.md')
    expect(deepPaths).toContain('/all/数据模型/DeleteReason.md')
    expect(deepPaths).not.toContain('/all/无关模块/OtherController_ping.md')
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}, 30000)
