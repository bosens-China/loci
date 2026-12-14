import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import type { LocalBrowserCrawler } from '../browser-crawler.js'
import { CrawlTaskCoordinator } from '../crawl-task-coordinator.js'
import { createForegroundCrawls } from '../local-http-crawls.js'
import { createLocalRuntime } from '../local-runtime.js'
import {
  acquireSourceEditRuntimeLock,
  hasActiveCrawlLocks,
  RuntimeLockedError
} from '../runtime-lock.js'

describe('抓取并发、锁隔离、提交一致性与跨进程控制', () => {
  it('指定页面在 auto 模式缺少浏览器时自动降级为 HTTP 且不触发安装', async () => {
    const server = createServer((_req, res) => {
      res.end('<html><title>Explicit</title><main><h1>Explicit Page</h1></main></html>')
    })
    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('测试端口不可用')
    const root = mkdtempSync(join(tmpdir(), 'loci-explicit-auto-fallback-'))
    const ensureInstalled = vi.fn(async () => {
      throw new Error('不应在 auto 模式下强制安装浏览器')
    })
    const browser = {
      isInstalled: () => false,
      fetchPage: vi.fn(),
      ensureInstalled,
      close: async () => undefined
    } as unknown as LocalBrowserCrawler
    const runtime = createLocalRuntime({ dataDir: root, cacheDir: root, browser })
    try {
      const origin = `http://127.0.0.1:${address.port}`
      const source = runtime.createSource({ url: `${origin}/guide`, mode: 'auto' })
      const result = await runtime.fetchPages(source.id, [`${origin}/extra`])
      expect(result.items).toMatchObject([{ url: `${origin}/extra`, status: 'inserted' }])
      expect(runtime.database.getSourceConfig(source.id).fetchMode).toBe('http')
    } finally {
      await runtime.close()
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('整库抓取不重复抓取或重复计数已在收录范围内的显式目标，且 OpenAPI 文档与路径冲突安全处理', async () => {
    const hits = new Map<string, number>()
    const server = createServer((req, res) => {
      const path = req.url ?? '/'
      hits.set(path, (hits.get(path) ?? 0) + 1)
      if (path === '/guide/start') {
        res.end('<html><title>Start</title><main>Start</main></html>')
        return
      }
      res.writeHead(404).end()
    })
    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('测试端口不可用')
    const root = mkdtempSync(join(tmpdir(), 'loci-target-dedup-'))
    const runtime = createLocalRuntime({ dataDir: root, cacheDir: root })
    try {
      const origin = `http://127.0.0.1:${address.port}`
      const source = runtime.createSource({
        url: `${origin}/guide/start`,
        scopePath: '/guide',
        mode: 'http'
      })
      runtime.database.registerExplicitPageTargets(source.id, [`${origin}/guide/start`])
      const progress = await runtime.crawlSource(source.id)
      expect(progress.succeeded).toBe(1)
      expect(hits.get('/guide/start')).toBe(1)
      expect(runtime.database.listExplicitPageTargets(source.id)).toMatchObject([
        { url: `${origin}/guide/start`, status: 'current' }
      ])

      // OpenAPI 派生文档在缩小 scopePath 时不被误删，手工创建冲突路径返回可读错误。
      const apiSource = runtime.createSource({
        url: 'https://api.example.com/docs',
        scopePath: '/',
        mode: 'http'
      })
      runtime.database.commitSourceCrawl(apiSource.id, {
        documents: [
          {
            sourceId: apiSource.id,
            url: 'https://api.example.com/openapi.json#loci-openapi=index.md',
            title: 'API',
            markdown: '# API',
            language: 'und',
            fetchMode: 'http',
            relativePath: 'index.md',
            crawledAt: new Date().toISOString()
          }
        ],
        deletedUrls: [],
        replaceAll: true,
        resolution: { firstUrl: apiSource.url, mode: 'http', iconUrl: null, discovery: 'openapi' }
      })
      runtime.patchSource(apiSource.id, { scopePath: '/docs' }, true)
      expect(runtime.database.listDocumentSummaries(apiSource.id)).toHaveLength(1)
      expect(() =>
        runtime.createDocument(apiSource.id, {
          title: 'Conflict',
          path: 'index.md',
          content: 'dup'
        })
      ).toThrow('该路径的文档已存在')
    } finally {
      await runtime.close()
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('编辑锁不触发 isCrawling/hasActiveCrawlLocks，且并发整库抓取会等待释放后正常完成', async () => {
    const server = createServer((_req, res) => {
      res.end('<html><title>Docs</title><main>Hello</main></html>')
    })
    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('测试端口不可用')
    const root = mkdtempSync(join(tmpdir(), 'loci-edit-lock-'))
    const runtime = createLocalRuntime({ dataDir: root, cacheDir: root })
    try {
      const origin = `http://127.0.0.1:${address.port}`
      const source = runtime.createSource({ url: `${origin}/guide`, mode: 'http' })
      const editLock = acquireSourceEditRuntimeLock(root, source.id, '测试编辑')
      expect(runtime.isCrawling(source.id)).toBe(false)
      expect(hasActiveCrawlLocks(root)).toBe(false)

      const crawlPromise = runtime.crawlSource(source.id)
      setTimeout(() => editLock.release(), 80)
      await expect(crawlPromise).resolves.toMatchObject({ succeeded: 1, failed: 0 })
    } finally {
      await runtime.close()
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('CrawlTaskCoordinator 首调用方取消不会中断仍在等待的跟随者，全部取消才终止底层任务', async () => {
    const coordinator = new CrawlTaskCoordinator()
    let underlyingAborted = false
    let finish!: () => void
    const start = (_onProgress: unknown, signal: AbortSignal) =>
      new Promise<{ ok: true }>((resolve, reject) => {
        signal.addEventListener('abort', () => {
          underlyingAborted = true
          reject(signal.reason)
        })
        finish = () => resolve({ ok: true })
      })

    const leaderController = new AbortController()
    const followerController = new AbortController()
    const leader = coordinator.run('lib-1', start, undefined, leaderController.signal, 'k1')
    const follower = coordinator.run('lib-1', start, undefined, followerController.signal, 'k1')

    leaderController.abort(new Error('leader cancelled'))
    await expect(leader).rejects.toThrow('leader cancelled')
    expect(underlyingAborted).toBe(false)

    finish()
    await expect(follower).resolves.toEqual({ ok: true })
    expect(underlyingAborted).toBe(false)
  })

  it('前台 HTTP 抓取能拒绝与外部进程冲突的请求并同步取消跨进程 CLI 抓取', async () => {
    const root = mkdtempSync(join(tmpdir(), 'loci-cross-proc-cancel-'))
    const runtime = createLocalRuntime({ dataDir: root, cacheDir: root })
    const crawls = createForegroundCrawls(runtime)
    const source = runtime.createSource({ url: 'https://docs.example.com/guide', mode: 'http' })
    const lockUrl = pathToFileURL(resolve('src/runtime-lock.ts')).href
    const script = `
      import { DatabaseSync } from 'node:sqlite'
      import { acquireRunningCrawl } from ${JSON.stringify(lockUrl)}
      const [dir, sourceId] = process.argv.slice(1)
      const lock = acquireRunningCrawl(dir, sourceId, 'CLI 后台抓取', undefined, false)
      const db = new DatabaseSync(dir + '/loci.sqlite', { timeout: 5000 })
      const now = new Date().toISOString()
      db.prepare("INSERT INTO crawl_runs (id, source_id, status, started_at, updated_at, progress_json) VALUES (?, ?, 'running', ?, ?, ?)").run(
        lock.runId, sourceId, now, now, JSON.stringify({ kind: 'sync', requestKey: 'external-other-key' })
      )
      process.send({ runId: lock.runId })
      lock.signal.addEventListener('abort', () => {
        const done = new Date().toISOString()
        db.prepare("UPDATE crawl_runs SET status = 'failed', finished_at = ?, updated_at = ?, error_message = '抓取已取消', progress_json = ? WHERE id = ?").run(
          done, done, JSON.stringify({ kind: 'sync', cancelled: true }), lock.runId
        )
        lock.release()
        db.close()
        process.exit(0)
      }, { once: true })
      setInterval(() => {}, 10_000)
    `
    const child = spawn(
      process.execPath,
      ['--experimental-transform-types', '--input-type=module', '--eval', script, root, source.id],
      { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] }
    )
    const exited = once(child, 'exit')
    try {
      await Promise.race([
        once(child, 'message'),
        exited.then(() => {
          throw new Error('外部抓取子进程提前退出')
        })
      ])
      expect(() => crawls.start(source.id, ['https://docs.example.com/extra'])).toThrow(
        RuntimeLockedError
      )
      const cancelled = crawls.cancel(source.id)
      expect(cancelled).toMatchObject({ libraryId: source.id, status: 'cancelled' })
      await exited
      expect(runtime.getLibraryCrawlStatus(source.id)?.status).toBe('cancelled')
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL')
      await exited.catch(() => undefined)
      await crawls.close()
      await runtime.close()
      rmSync(root, { recursive: true, force: true })
    }
  }, 15_000)
})
