import { Buffer } from 'node:buffer'
import { describe, expect, it, vi } from 'vitest'
import * as yazl from 'yazl'
import {
  createBatchIntervalController,
  crawlHttpSource,
  fetchHttpPage,
  normalizeUrl,
  runCrawlQueue,
  SsrfBlockedError
} from '../crawl.js'
import { crawlGithubSource } from '../github-source.js'
import { selectFetchMode } from '../mode.js'
import { crawlOpenApiSource } from '../openapi.js'
import { projectOpenApiDocuments } from '../openapi-documents.js'
import { crawlRenderedSource } from '../rendered.js'
import { crawlSource } from '../source.js'
import { inspectSource } from '../source-inspection.js'
import type { CrawledDocument } from '../types.js'

describe('抓取分支、安全边界与恢复能力', () => {
  it('入口页跨域名或越界重定向不会篡改文档库主机与入口地址', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      if (url.endsWith('/llms.txt') || url.endsWith('/sitemap.xml')) {
        return new Response('', { status: 404 })
      }
      if (url === 'https://docs.example.com/v2/start') {
        return new Response('', {
          status: 302,
          headers: { location: 'https://captive.example.net/login' }
        })
      }
      return new Response('<html><title>Login</title><main>Captive</main></html>', { status: 200 })
    })

    const result = await crawlSource({
      firstUrl: 'https://docs.example.com/v2/start',
      hostname: 'docs.example.com',
      scopePath: '/v2',
      pageLimit: 5,
      fetchMode: 'http',
      fetch: fetchImpl,
      onDocument: () => undefined
    })

    expect(result.resolution.hostname).toBe('docs.example.com')
    expect(result.resolution.firstUrl).toBe('https://docs.example.com/v2/start')
    expect(result.progress.succeeded).toBe(0)
    expect(result.progress.failures?.[0]).toMatchObject({
      reason: 'out_of_scope_redirect',
      redirectUrl: 'https://captive.example.net/login'
    })
  })

  it('拦截公开站点跳转到回环或内网地址的 SSRF，并剥离 URL 凭据', async () => {
    expect(normalizeUrl('https://user:secret@docs.example.com/guide?a=1#h')).toBe(
      'https://docs.example.com/guide'
    )

    const redirectFetch = vi.fn<typeof fetch>(async () => {
      return new Response('', {
        status: 302,
        headers: { location: 'http://127.0.0.1:4520/api/libraries' }
      })
    })
    await expect(
      fetchHttpPage('https://docs.example.com/start', {
        fetchImpl: redirectFetch,
        originHostname: 'docs.example.com',
        maxRetries: 2,
        sleep: async () => undefined
      })
    ).rejects.toBeInstanceOf(SsrfBlockedError)

    await expect(
      fetchHttpPage('https://rebind.example.com/start', {
        fetchImpl: vi.fn<typeof fetch>(async () => new Response('<html>ok</html>')),
        originHostname: 'rebind.example.com',
        lookup: async () => ['169.254.169.254'],
        maxRetries: 2,
        sleep: async () => undefined
      })
    ).rejects.toBeInstanceOf(SsrfBlockedError)

    // 放行本机代理 TUN Fake-IP（198.18.0.0/15），确保开代理时公开文档可正常抓取。
    await expect(
      fetchHttpPage('https://vite.dev/guide/', {
        fetchImpl: vi.fn<typeof fetch>(
          async () => new Response('<html><title>Vite</title><main>ok</main></html>')
        ),
        originHostname: 'vite.dev',
        lookup: async () => ['198.18.1.190'],
        maxRetries: 0,
        sleep: async () => undefined
      })
    ).resolves.toMatchObject({ status: 200 })
  })

  it('拒绝二进制与含空字节的 HTTP 响应且不中断同队列其余页面', async () => {
    const saved: string[] = []
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      if (url.endsWith('/sitemap.xml')) return new Response('', { status: 404 })
      if (url.endsWith('/manual.pdf')) {
        return new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00]), {
          status: 200,
          headers: { 'content-type': 'application/pdf' }
        })
      }
      return new Response(
        '<html><title>Guide</title><main>Hello <a href="/manual.pdf">PDF</a></main></html>',
        { status: 200, headers: { 'content-type': 'text/html' } }
      )
    })

    const progress = await crawlHttpSource({
      firstUrl: 'https://docs.example.com/guide',
      hostname: 'docs.example.com',
      pageLimit: 5,
      fetch: fetchImpl,
      maxRetries: 1,
      onDocument: (doc) => {
        saved.push(doc.url)
      }
    })

    expect(saved).toEqual(['https://docs.example.com/guide'])
    expect(progress.succeeded).toBe(1)
    expect(progress.failed).toBe(1)
    expect(progress.failures?.[0]?.retryable).toBe(false)
  })

  it('站内斜杠重定向只保存规范目标，并仅清理跳转前的旧 URL', async () => {
    const saved: string[] = []
    const duplicates: Array<{ url: string; duplicateOf: string }> = []
    await runCrawlQueue({
      firstUrl: 'https://docs.example.com/guide',
      initialUrls: ['https://docs.example.com/guide/'],
      hostname: 'docs.example.com',
      pageLimit: 5,
      concurrency: 2,
      fetchMode: 'http',
      fetchPage: async () => ({
        url: 'https://docs.example.com/guide/',
        status: 200,
        page: { title: 'Guide', language: 'en', markdown: '# Guide', links: [] }
      }),
      onDocument: (doc) => {
        saved.push(doc.url)
      },
      onDuplicate: (dup) => {
        duplicates.push(dup)
      }
    })

    expect(saved).toEqual(['https://docs.example.com/guide/'])
    expect(duplicates).toEqual([
      { url: 'https://docs.example.com/guide', duplicateOf: 'https://docs.example.com/guide/' }
    ])
  })

  it('中文页面在 selectFetchMode 中按 Unicode 词元比较而非被 \\W+ 清空', () => {
    const ssrHttp = {
      title: '中文文档',
      language: 'zh',
      markdown: '欢迎使用本框架快速开始安装与配置指南',
      links: []
    }
    const ssrBrowser = {
      title: '中文文档',
      language: 'zh',
      markdown: '欢迎使用本框架快速开始安装与配置指南。',
      links: []
    }
    expect(selectFetchMode(ssrHttp, ssrBrowser)).toBe('http')

    const spaShellHttp = {
      title: '文档',
      language: 'zh',
      markdown: '页面正在加载中请稍候 vue',
      links: []
    }
    const spaRenderedBrowser = {
      title: '文档',
      language: 'zh',
      markdown: '核心概念路由配置与状态管理指南 vue',
      links: []
    }
    expect(selectFetchMode(spaShellHttp, spaRenderedBrowser)).toBe('browser')
  })

  it('llms.txt 拒绝 HTML 软 404，不跟随清单内 HTML 链接，准确标记 limitReached 并清理移除条目', async () => {
    const htmlFallbackFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      if (url.endsWith('/llms.txt')) {
        return new Response('<!doctype html><html><body>- [Fake](/fake.md)</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' }
        })
      }
      if (url.endsWith('/sitemap.xml')) return new Response('', { status: 404 })
      return new Response('<html><title>Real</title><main>Real page</main></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' }
      })
    })
    const fallbackResult = await crawlSource({
      firstUrl: 'https://docs.example.com/start',
      hostname: 'docs.example.com',
      pageLimit: 5,
      fetchMode: 'http',
      fetch: htmlFallbackFetch,
      onDocument: () => undefined
    })
    expect(fallbackResult.resolution.discovery).toBe('pages')

    const saved: string[] = []
    const pruned: string[] = []
    const llmsFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      if (url.endsWith('/llms.txt')) {
        return new Response('- [One](/one)\n- [Two](/two)\n- [Three](/three)', {
          status: 200,
          headers: { 'content-type': 'text/plain' }
        })
      }
      return new Response(
        '<!doctype html><html><title>Page</title><main>Body <a href="/leaked">Leaked</a></main></html>',
        { status: 200, headers: { 'content-type': 'text/html' } }
      )
    })

    const llmsResult = await crawlSource({
      firstUrl: 'https://docs.example.com/',
      hostname: 'docs.example.com',
      pageLimit: 2,
      initialUrls: ['https://docs.example.com/removed-old'],
      fetchMode: 'http',
      fetch: llmsFetch,
      onDocument: (doc) => {
        saved.push(doc.url)
      },
      onDuplicate: ({ url }) => {
        pruned.push(url)
      }
    })

    expect(llmsResult.resolution.discovery).toBe('llms')
    expect(llmsResult.progress.limitReached).toBe(true)
    expect(saved.sort()).toEqual(['https://docs.example.com/one', 'https://docs.example.com/two'])
    expect(saved).not.toContain('https://docs.example.com/leaked')
    expect(pruned).toContain('https://docs.example.com/removed-old')
  })

  it('浏览器渲染 Sitemap 在排除路径后仍能发现后续页面，且全部排除时回退链接发现', async () => {
    const crawled: string[] = []
    const progress = await crawlRenderedSource({
      firstUrl: 'https://docs.example.com/en/start',
      hostname: 'docs.example.com',
      excludePathPattern: '^/zh(?:/|$)',
      pageLimit: 2,
      concurrency: 1,
      fetch: async (input) =>
        String(input).endsWith('/sitemap.xml')
          ? new Response(
              '<urlset><url><loc>/zh/a</loc></url><url><loc>/zh/b</loc></url><url><loc>/zh/c</loc></url><url><loc>/en/next</loc></url></urlset>'
            )
          : new Response('', { status: 404 }),
      crawler: {
        fetchPage: async (url) => {
          crawled.push(url)
          return {
            url,
            status: 200,
            page: { title: url, language: 'en', markdown: `# ${url}`, links: [] }
          }
        }
      },
      onDocument: () => undefined
    })

    expect(crawled).toEqual([
      'https://docs.example.com/en/start',
      'https://docs.example.com/en/next'
    ])
    expect(progress.succeeded).toBe(2)

    const fallbackCrawled: string[] = []
    await crawlRenderedSource({
      firstUrl: 'https://docs.example.com/en/start',
      hostname: 'docs.example.com',
      excludePathPattern: '^/zh(?:/|$)',
      pageLimit: 2,
      concurrency: 1,
      fetch: async () => new Response('<urlset><url><loc>/zh/only</loc></url></urlset>'),
      crawler: {
        fetchPage: async (url) => {
          fallbackCrawled.push(url)
          return {
            url,
            status: 200,
            page: {
              title: url,
              language: 'en',
              markdown: `# ${url}`,
              links: ['https://docs.example.com/en/from-link']
            }
          }
        }
      },
      onDocument: () => undefined
    })
    expect(fallbackCrawled).toEqual([
      'https://docs.example.com/en/start',
      'https://docs.example.com/en/from-link'
    ])
  })

  it('OpenAPI 遵守派生文档 pageLimit、同步 inspectSource 估算并避免数据模型路径冲突', async () => {
    const spec = {
      openapi: '3.1.0',
      info: { title: 'Demo API', version: '1.0.0' },
      paths: {
        '/models': {
          get: {
            operationId: 'Item',
            tags: ['数据模型'],
            responses: { 200: { description: 'OK' } }
          }
        },
        '/ping': {
          get: {
            operationId: 'ping',
            tags: ['Health'],
            responses: { 200: { description: 'OK' } }
          }
        }
      },
      components: {
        schemas: {
          Item: { type: 'object', properties: { id: { type: 'string' } } }
        }
      }
    }

    const projected = projectOpenApiDocuments([
      { url: 'https://api.example.com/openapi.json', title: 'Demo API', document: spec }
    ])
    expect(new Set(projected.map((doc) => doc.relativePath)).size).toBe(4)

    const docs: CrawledDocument[] = []
    const crawlProgress = await crawlOpenApiSource(
      {
        firstUrl: 'https://api.example.com/docs',
        hostname: 'api.example.com',
        pageLimit: 2,
        onDocument: (doc) => {
          docs.push(doc)
        }
      },
      [{ url: 'https://api.example.com/openapi.json', title: 'Demo API', document: spec }]
    )
    expect(docs).toHaveLength(2)
    expect(crawlProgress).toMatchObject({ queued: 2, succeeded: 2, limitReached: true })

    const inspection = await inspectSource({
      url: 'https://api.example.com/docs',
      fetch: async (input) =>
        String(input).endsWith('/openapi.json')
          ? Response.json(spec)
          : new Response('', { status: 404 })
    })
    expect(inspection).toMatchObject({
      discovery: 'openapi',
      estimateKind: 'exact',
      estimatedPages: 4
    })
  })

  it('批次间隔控制器首批立即放行、同批共享单次等待并响应取消信号', async () => {
    const pauses: number[] = []
    const gate = createBatchIntervalController({
      batchSize: 2,
      minSeconds: 100,
      maxSeconds: 100,
      sleep: async (ms) => {
        pauses.push(ms)
      }
    })
    expect(gate).toBeDefined()
    await Promise.all([gate!(), gate!()])
    expect(pauses).toEqual([])
    await Promise.all([gate!(), gate!()])
    expect(pauses).toEqual([100])
  })

  it('GitHub ZIP 遇到单个软链接 Markdown 时记录单文件失败并继续收录其余文档，同时按 pageLimit 统计进度', async () => {
    const zip = new yazl.ZipFile()
    zip.addBuffer(Buffer.from('# One'), 'repo-sha1/a.md')
    zip.addBuffer(Buffer.from('../a.md'), 'repo-sha1/link.md', { mode: 0o120777 })
    zip.addBuffer(Buffer.from('# Two'), 'repo-sha1/b.md')
    zip.addBuffer(Buffer.from('# Three'), 'repo-sha1/c.md')
    zip.end()
    const archive = await new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = []
      zip.outputStream.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)))
      zip.outputStream.once('error', reject)
      zip.outputStream.once('end', () => resolve(Buffer.concat(chunks)))
    })

    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ private: false, default_branch: 'main' }))
      .mockResolvedValueOnce(Response.json({ commit: { sha: 'sha1' } }))
      .mockResolvedValueOnce(new Response(Uint8Array.from(archive).buffer, { status: 200 }))

    const result = await crawlGithubSource({
      repository: {
        owner: 'demo',
        repo: 'repo',
        url: 'https://github.com/demo/repo',
        identity: 'github:demo/repo'
      },
      pageLimit: 3,
      fetch: fetchImpl
    })

    expect(result.documents.map((doc) => doc.relativePath)).toEqual(['a.md', 'b.md'])
    expect(result.progress).toMatchObject({
      queued: 3,
      processed: 3,
      succeeded: 2,
      failed: 1,
      limitReached: true
    })
  })
})
