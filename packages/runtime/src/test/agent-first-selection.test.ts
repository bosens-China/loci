import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDatabase, LOCI_SCHEMA_VERSION } from '../database.js'
import { createLocalRuntime, SourceContentRemovalRequired } from '../local-runtime.js'
import { deleteDocumentsOutsideScope } from '../database-source-scope.js'
import { handleOpenApiHashExplicitFetch } from '../explicit-page-openapi.js'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'loci-agent-first-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('Agent-First runtime 白名单持久化、迁移与标题回填', () => {
  it('支持 v23 数据库原地迁移到 v24 并保留旧库数据', () => {
    const dir = makeTempDir()
    const dbPath = join(dir, 'loci.sqlite')
    const initial = createDatabase(dbPath)
    const created = initial.createSource({
      name: '192',
      url: 'http://192.0.2.10:18080/doc.html',
      mode: 'auto',
      pageLimit: 1000,
      scopePath: '/',
      excludePathPattern: null,
      httpConcurrency: null,
      browserConcurrency: null
    })
    initial.close()

    const raw = new DatabaseSync(dbPath)
    raw.exec('PRAGMA user_version = 23')
    // 模拟旧表尚未拥有 include_paths 列。
    raw.exec('ALTER TABLE document_sources DROP COLUMN include_paths')
    raw.close()

    const migrated = createDatabase(dbPath)
    expect(migrated.schemaVersion).toBe(LOCI_SCHEMA_VERSION)
    const loaded = migrated.getSource(created.id)
    expect(loaded.name).toBe('192')
    expect(loaded.includePaths).toBeNull()
    migrated.close()
  })

  it('允许 OpenAPI 入口页设置中文白名单与 scopePath，省略 name 时不截成纯 IP 段 192', async () => {
    const dir = makeTempDir()
    const runtime = createLocalRuntime({ dataDir: dir, cacheDir: join(dir, 'cache') })
    try {
      const created = runtime.createSource({
        url: 'http://192.0.2.10:18080/doc.html',
        scopePath: '/订单管理',
        includePaths: ['订单管理', '/%E8%AE%A2%E5%8D%95%E7%AE%A1%E7%90%86/']
      })
      expect(created.name).toBe('192.0.2.10')
      expect(created.scopePath).toBe('/订单管理')
      expect(created.includePaths).toEqual(['/订单管理'])

      // 省略 includePaths 更新元信息时保留原有白名单。
      const renamed = runtime.updateSource(created.id, {
        name: created.name,
        url: created.url,
        mode: created.mode,
        pageLimit: created.pageLimit,
        scopePath: created.scopePath,
        excludePathPattern: created.excludePathPattern ?? null,
        httpConcurrency: created.httpConcurrency,
        browserConcurrency: created.browserConcurrency,
        category: '开放平台',
        version: 'v1'
      })
      expect(renamed.includePaths).toEqual(['/订单管理'])
      expect(renamed.category).toBe('开放平台')

      // 显式清空 includePaths 恢复全量。
      const cleared = runtime.patchSource(created.id, { includePaths: [] }, true)
      expect(cleared.includePaths).toBeNull()

      // 新增白名单且不允许裁剪时抛出 SourceContentRemovalRequired。
      expect(() => runtime.patchSource(created.id, { includePaths: ['/订单管理'] }, false)).toThrow(
        SourceContentRemovalRequired
      )
    } finally {
      await runtime.close()
    }
  })

  it('仅在 autoName 为 true 时自动回填真实标题，显式命名不会被覆盖', () => {
    const dir = makeTempDir()
    const db = createDatabase(join(dir, 'loci.sqlite'))
    try {
      const autoSource = db.createSource({
        name: '192.0.2.10',
        autoName: true,
        url: 'http://192.0.2.10:18080/doc.html',
        mode: 'auto',
        pageLimit: 1000,
        scopePath: '/',
        excludePathPattern: null,
        httpConcurrency: null,
        browserConcurrency: null
      })
      db.updateResolvedSource(
        autoSource.id,
        autoSource.url,
        'http',
        null,
        undefined,
        'openapi',
        '示例开放平台'
      )
      expect(db.getSource(autoSource.id).name).toBe('示例开放平台')

      const customSource = db.createSource({
        name: '自定义库名',
        url: 'http://198.51.100.10:18080/doc.html',
        mode: 'auto',
        pageLimit: 1000,
        scopePath: '/',
        excludePathPattern: null,
        httpConcurrency: null,
        browserConcurrency: null
      })
      db.updateResolvedSource(
        customSource.id,
        customSource.url,
        'http',
        null,
        undefined,
        'openapi',
        '示例开放平台'
      )
      expect(db.getSource(customSource.id).name).toBe('自定义库名')
    } finally {
      db.close()
    }
  })

  it('备份导出与恢复保留 include_paths 且兼容不含该字段的旧备份', () => {
    const dir = makeTempDir()
    const sourceDb = createDatabase(join(dir, 'source.sqlite'))
    const targetDb = createDatabase(join(dir, 'target.sqlite'))
    try {
      sourceDb.createSource({
        name: '示例开放平台',
        url: 'http://192.0.2.10:18080/doc.html',
        mode: 'http',
        pageLimit: 1000,
        scopePath: '/',
        includePaths: ['/订单管理'],
        excludePathPattern: null,
        httpConcurrency: null,
        browserConcurrency: null
      })
      const backup = sourceDb.exportBackup()
      targetDb.importBackup(backup, { replaceAll: true })
      expect(targetDb.listSources()[0]?.includePaths).toEqual(['/订单管理'])

      const legacyBackup = structuredClone(backup)
      for (const s of legacyBackup.data.sources) {
        delete s.include_paths
      }
      targetDb.importBackup(legacyBackup, { replaceAll: true })
      expect(targetDb.listSources()[0]?.includePaths).toBeNull()
    } finally {
      sourceDb.close()
      targetDb.close()
    }
  })

  it('OpenAPI hash 深链抓取先上报活跃进度、按实际篇数计数并自动回填标题', async () => {
    const dir = makeTempDir()
    const runtime = createLocalRuntime({ dataDir: dir, cacheDir: join(dir, 'cache') })
    const spec = {
      openapi: '3.0.1',
      info: { title: '示例开放平台', version: '1.0.0' },
      paths: {
        '/order/{id}': {
          delete: {
            tags: ['订单管理'],
            summary: '删除订单',
            operationId: 'OrderController_delete',
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/CommonResultBoolean' }
                  }
                }
              }
            }
          }
        }
      },
      components: { schemas: { CommonResultBoolean: { type: 'object' } } }
    }
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      if (url === 'http://192.0.2.10:18080/v3/api-docs/swagger-config') {
        return Response.json({ urls: [{ name: 'all', url: '/v3/api-docs/all' }] })
      }
      if (url === 'http://192.0.2.10:18080/v3/api-docs/all') {
        return Response.json(spec)
      }
      return new Response('', { status: 404 })
    })
    vi.stubGlobal('fetch', fetchMock)
    try {
      const source = runtime.createSource({ url: 'http://192.0.2.10:18080/doc.html' })
      expect(source.name).toBe('192.0.2.10')
      const snapshots: Array<{
        queued: number
        succeeded: number
        activeRunId: string | undefined
      }> = []
      const res = await handleOpenApiHashExplicitFetch({
        database: runtime.database,
        dataDir: dir,
        owner: 'test',
        sourceId: source.id,
        source: runtime.database.getSourceConfig(source.id),
        requestedUrls: [
          'http://192.0.2.10:18080/doc.html#/all/%E8%AE%A2%E5%8D%95%E7%AE%A1%E7%90%86/OrderController_delete'
        ],
        onProgress: (progress) => {
          snapshots.push({
            queued: progress.queued,
            succeeded: progress.succeeded,
            activeRunId: runtime.database.getActiveCrawlRun(source.id)?.id
          })
        }
      })
      expect(res?.progress).toMatchObject({ queued: 3, processed: 3, succeeded: 3, failed: 0 })
      expect(snapshots[0]?.activeRunId).toBeTruthy()
      expect(snapshots[0]).toMatchObject({ queued: 0, succeeded: 0 })
      expect(snapshots.at(-1)).toMatchObject({ queued: 3, succeeded: 3 })
      expect(runtime.database.getSource(source.id).name).toBe('示例开放平台')
      expect(runtime.database.getSource(source.id).pages).toBe(3)
    } finally {
      vi.unstubAllGlobals()
      await runtime.close()
    }
  })

  it('deleteDocumentsOutsideScope 保护手工文档且兼容省略分组前缀的 OpenAPI 白名单', () => {
    const dir = makeTempDir()
    const dbPath = join(dir, 'loci.sqlite')
    const db = createDatabase(dbPath)
    const raw = new DatabaseSync(dbPath)
    try {
      const source = db.createSource({
        name: '示例开放平台',
        url: 'http://192.0.2.10:18080/doc.html',
        mode: 'http',
        pageLimit: 1000,
        scopePath: '/',
        includePaths: ['/订单管理'],
        excludePathPattern: null,
        httpConcurrency: null,
        browserConcurrency: null
      })
      raw
        .prepare(
          `INSERT INTO documents (id, source_id, title, url, crawled_at, markdown, language, fetch_mode, manual, relative_path)
           VALUES (?, ?, ?, ?, ?, ?, 'und', 'http', ?, ?)`
        )
        .run(
          'manual-1',
          source.id,
          '手工备注',
          'http://192.0.2.10:18080/notes/manual',
          new Date().toISOString(),
          '# Manual',
          1,
          'notes/manual.md'
        )
      raw
        .prepare(
          `INSERT INTO documents (id, source_id, title, url, crawled_at, markdown, language, fetch_mode, manual, relative_path)
           VALUES (?, ?, ?, ?, ?, ?, 'und', 'http', 0, ?)`
        )
        .run(
          'op-keep',
          source.id,
          '删除订单',
          'http://192.0.2.10:18080/v3/api-docs/all#loci-openapi=all%2F%E8%AE%A2%E5%8D%95%E7%AE%A1%E7%90%86%2FOrderController_delete.md',
          new Date().toISOString(),
          '# Keep',
          'all/订单管理/OrderController_delete.md'
        )
      raw
        .prepare(
          `INSERT INTO documents (id, source_id, title, url, crawled_at, markdown, language, fetch_mode, manual, relative_path)
           VALUES (?, ?, ?, ?, ?, ?, 'und', 'http', 0, ?)`
        )
        .run(
          'op-drop',
          source.id,
          '用户列表',
          'http://192.0.2.10:18080/v3/api-docs/all#loci-openapi=all%2F%E7%94%A8%E6%88%B7%2FUserController_list.md',
          new Date().toISOString(),
          '# Drop',
          'all/用户/UserController_list.md'
        )
      const deleted = deleteDocumentsOutsideScope(raw, source.id, '192.0.2.10', '/', null, 'web', [
        '/订单管理'
      ])
      expect(deleted).toBe(1)
      const remaining = raw
        .prepare('SELECT id FROM documents WHERE source_id = ? ORDER BY id')
        .all(source.id)
        .map((row) => (row as { id: string }).id)
      expect(remaining).toEqual(['manual-1', 'op-keep'])
    } finally {
      raw.close()
      db.close()
    }
  })

  it('脏 include_paths 列不阻塞查询、非法备份被拒绝，显式 --name vite 不被覆盖', async () => {
    const dir = makeTempDir()
    const dbPath = join(dir, 'loci.sqlite')
    const runtime = createLocalRuntime({ dataDir: dir, cacheDir: join(dir, 'cache') })
    try {
      const explicitVite = runtime.createSource({
        name: 'vite',
        url: 'https://vite.dev/guide/'
      })
      runtime.database.updateResolvedSource(
        explicitVite.id,
        explicitVite.url,
        'http',
        null,
        undefined,
        'pages',
        'Vite | Next Generation Frontend Tooling'
      )
      expect(runtime.database.getSource(explicitVite.id).name).toBe('vite')

      const raw = new DatabaseSync(dbPath)
      raw
        .prepare('UPDATE document_sources SET include_paths = ? WHERE id = ?')
        .run('{corrupt-json', explicitVite.id)
      raw.close()
      expect(
        runtime.listLibraries().find((item) => item.id === explicitVite.id)?.includePaths
      ).toBeNull()
      expect(runtime.database.getSourceConfig(explicitVite.id).includePaths).toBeNull()

      const exported = runtime.database.exportBackup()
      expect(exported.data.sources[0]?.include_paths).toBeNull()
      exported.data.sources[0]!.include_paths = '["//evil.com/path"]'
      expect(() => runtime.database.importBackup(exported, { replaceAll: false })).toThrow()
    } finally {
      await runtime.close()
    }
  })

  it('createSource 与 patchSource({ url }) 自动推导非根普通网页 scopePath', async () => {
    const dir = makeTempDir()
    const runtime = createLocalRuntime({ dataDir: dir, cacheDir: join(dir, 'cache') })
    try {
      const created = runtime.createSource({ url: 'https://eslint.org/docs/latest/' })
      expect(created.scopePath).toBe('/docs/latest')

      const updated = runtime.patchSource(created.id, { url: 'https://nodejs.org/api/' }, true)
      expect(updated.scopePath).toBe('/api')

      const openApi = runtime.createSource({ url: 'http://192.0.2.10:18080/doc.html#/all/tag' })
      expect(openApi.scopePath).toBe('/')
    } finally {
      await runtime.close()
    }
  })
})
