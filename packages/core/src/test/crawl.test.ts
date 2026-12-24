import { describe, expect, it, vi } from 'vitest'
import { crawlHttpSource, isImmediateStaticHostname, parsePage } from '../crawl.js'

describe('页面候选链接', () => {
  it('保留可帮助 Agent 理解 URL 的链接标题及来源', () => {
    const page = parsePage(
      '<main><a href="/api" aria-label="API 参考"></a><a href="/components/button"></a></main>',
      'https://example.com/docs'
    )
    expect(page.linkCandidates).toEqual([
      { url: 'https://example.com/api', title: 'API 参考', titleSource: 'link_text' },
      {
        url: 'https://example.com/components/button',
        title: 'button',
        titleSource: 'pathname'
      }
    ])
  })

  it('清理文档框架面包屑、翻页条与编辑链接噪音，同时保留正文标题、代码块与站内链接', () => {
    const html = `
      <html lang="zh">
        <head><title>快速开始</title></head>
        <body>
          <main>
            <div class="breadcrumbs"><a href="/docs">Docs</a> / Guide</div>
            <h1>快速开始</h1>
            <p>这是核心安装说明。</p>
            <pre><code>pnpm add loci</code></pre>
            <a href="https://github.com/org/repo/edit/main/guide.md">Edit this page</a>
            <div class="VPDocFooter"><a href="/docs/next">下一页</a></div>
          </main>
        </body>
      </html>
    `
    const page = parsePage(html, 'https://example.com/docs/guide')
    expect(page.markdown).toContain('# 快速开始')
    expect(page.markdown).toContain('pnpm add loci')
    expect(page.markdown).not.toContain('Edit this page')
    expect(page.markdown).not.toContain('下一页')
    expect(page.links).toContain('https://example.com/docs/next')
  })

  it('剔除内联 data: base64 图片载荷，同时保留懒加载真实图片与正常外链图片', () => {
    const html = `
      <html lang="zh">
        <head><title>云服务文档</title></head>
        <body>
          <main>
            <h1>云服务文档</h1>
            <img alt="Logo" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB" />
            <img alt="架构图" src="data:image/gif;base64,R0lGODlhAQAB" data-src="https://cdn.example.com/arch.png" />
            <img alt="普通图" src="https://cdn.example.com/diagram.png" />
            <p>真实正文内容。</p>
          </main>
        </body>
      </html>
    `
    const page = parsePage(html, 'https://example.com/docs')
    expect(page.markdown).toContain('# 云服务文档')
    expect(page.markdown).toContain('真实正文内容。')
    expect(page.markdown).not.toContain('data:image/')
    expect(page.markdown).not.toContain('base64')
    expect(page.markdown).toContain('https://cdn.example.com/arch.png')
    expect(page.markdown).toContain('https://cdn.example.com/diagram.png')
  })

  it('清理标题锚点、同页包裹链接、Copy 按钮、javascript 链接与 TOC 折叠块，并修复 VitePress 代码块语言', () => {
    const html = `
      <html lang="zh">
        <head><title>CORS Middleware</title></head>
        <body>
          <main>
            <button type="button">Copy markdown</button>
            <details><summary>Table Of Contents</summary><ul><li><a href="#bm25">bm25 ranking</a></li></ul></details>
            <h1>CORS Middleware <a class="header-anchor" href="#cors-middleware">&#8203;</a></h1>
            <h2>GraphQL <a class="headerlink" href="#graphql" title="Permanent link">¶</a></h2>
            <h2><a href="?id=handling-errors#handling-errors">Handling errors</a></h2>
            <a href="javascript:void(0)">Menu</a>
            <div class="language-ts vp-adaptive-theme">
              <button title="Copy Code" class="copy"></button>
              <span class="lang">ts</span>
              <pre><code>export const ok = true</code></pre>
            </div>
            <p id="bm25">真实的 bm25 正文说明。</p>
          </main>
        </body>
      </html>
    `
    const page = parsePage(html, 'https://example.com/docs/cors')
    expect(page.markdown).not.toContain('Copy markdown')
    expect(page.markdown).not.toContain('Table Of Contents')
    expect(page.markdown).not.toContain('¶')
    expect(page.markdown).not.toContain('\u200B')
    expect(page.markdown).not.toContain('javascript:')
    expect(page.markdown).not.toContain('?id=handling-errors')
    expect(page.markdown).toContain('# CORS Middleware')
    expect(page.markdown).toContain('## GraphQL')
    expect(page.markdown).toContain('## Handling errors')
    expect(page.markdown).toContain('```ts')
    expect(page.markdown).not.toMatch(/^ts\s*$/mu)
    expect(page.markdown).toContain('真实的 bm25 正文说明。')
  })

  it('pages 模式传入 includePaths 白名单时只抓取目标及其祖先路径，不触发全站失控爬取', async () => {
    const fetched: string[] = []
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      if (url.endsWith('/sitemap.xml') || url.endsWith('/robots.txt')) {
        return new Response('', { status: 404 })
      }
      fetched.push(url)
      if (url.endsWith('/fts5.html')) {
        return new Response(
          '<main><h1>FTS5</h1><a href="/fts3.html">FTS3</a><a href="/unrelated.html">No</a><a href="/docs/other.html">Other</a></main>'
        )
      }
      return new Response('<main><h1>FTS3</h1></main>')
    })
    const saved: string[] = []
    const result = await crawlHttpSource({
      firstUrl: 'https://sqlite.org/fts5.html',
      hostname: 'sqlite.org',
      scopePath: '/',
      includePaths: ['/fts5.html', '/fts3.html'],
      pageLimit: 100,
      concurrency: 1,
      fetch: fetchImpl,
      sleep: async () => undefined,
      onDocument: (doc) => {
        saved.push(doc.url)
      }
    })
    expect(result.succeeded).toBe(2)
    expect(fetched.sort()).toEqual(['https://sqlite.org/fts3.html', 'https://sqlite.org/fts5.html'])
    expect(saved.sort()).toEqual(['https://sqlite.org/fts3.html', 'https://sqlite.org/fts5.html'])
  })

  it('pages + includePaths 以根路径为起始页时允许种子页扫描一次但不落库、不回绕', async () => {
    const fetched: string[] = []
    const saved: string[] = []
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      if (url.endsWith('/sitemap.xml') || url.endsWith('/robots.txt')) {
        return new Response('', { status: 404 })
      }
      fetched.push(url)
      if (url === 'https://sqlite.org/') {
        return new Response(
          '<main><a href="/fts5.html">FTS5</a><a href="/fts3.html">FTS3</a><a href="/unrelated.html">No</a></main>'
        )
      }
      return new Response('<main><h1>Doc</h1><a href="/">Home</a></main>')
    })
    const result = await crawlHttpSource({
      firstUrl: 'https://sqlite.org/',
      hostname: 'sqlite.org',
      scopePath: '/',
      includePaths: ['/fts5.html', '/fts3.html'],
      pageLimit: 100,
      concurrency: 1,
      fetch: fetchImpl,
      sleep: async () => undefined,
      onDocument: (doc) => {
        saved.push(doc.url)
      }
    })
    expect(result.succeeded).toBe(2)
    expect(fetched.sort()).toEqual([
      'https://sqlite.org/',
      'https://sqlite.org/fts3.html',
      'https://sqlite.org/fts5.html'
    ])
    expect(saved.sort()).toEqual(['https://sqlite.org/fts3.html', 'https://sqlite.org/fts5.html'])
  })
})

describe('静态 Pages 抓取', () => {
  it('只识别 GitHub Pages 与 GitLab Pages 的站点子域名', () => {
    expect(isImmediateStaticHostname('OWNER.GITHUB.IO.')).toBe(true)
    expect(isImmediateStaticHostname('GROUP.GITLAB.IO.')).toBe(true)
    expect(isImmediateStaticHostname('github.io')).toBe(false)
    expect(isImmediateStaticHostname('gitlab.io')).toBe(false)
    expect(isImmediateStaticHostname('ownergithub.io')).toBe(false)
    expect(isImmediateStaticHostname('group.gitlab.io.example.com')).toBe(false)
  })

  it('无 Sitemap 的 GitHub Pages 使用有界并发并响应任务控制', async () => {
    const baseUrl = 'https://owner.github.io/project'
    const sleep = vi.fn(async () => undefined)
    const waitIfPaused = vi.fn(async () => undefined)
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      if (url.endsWith('/sitemap.xml')) return new Response('', { status: 404 })
      if (url.endsWith('/start')) {
        return new Response(
          '<main><a href="/project/one">One</a><a href="/project/two">Two</a></main>'
        )
      }
      return new Response('<html><title>Page</title><main>Body</main></html>')
    })

    const result = await crawlHttpSource({
      firstUrl: `${baseUrl}/start`,
      hostname: 'owner.github.io',
      scopePath: '/project',
      pageLimit: 3,
      concurrency: 1,
      fetch: fetchImpl,
      sleep,
      waitIfPaused,
      onDocument: () => undefined
    })

    expect(result).toMatchObject({ queued: 3, succeeded: 3, failed: 0 })
  })

  it('展开 Sitemap 索引并将页面清单作为权威发现来源', async () => {
    const fetched: string[] = []
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      fetched.push(url)
      if (url.endsWith('/sitemap.xml')) {
        return new Response(
          '<sitemapindex><sitemap><loc>https://docs.example.com/pages.xml</loc></sitemap></sitemapindex>'
        )
      }
      if (url.endsWith('/pages.xml')) {
        return new Response('<urlset><url><loc>/guide</loc></url></urlset>')
      }
      return new Response('<main><a href="/from-page">page link</a></main>')
    })
    const documents: string[] = []

    await crawlHttpSource({
      firstUrl: 'https://docs.example.com/start',
      hostname: 'docs.example.com',
      pageLimit: 10,
      concurrency: 1,
      fetch: fetchImpl,
      sleep: async () => undefined,
      onDocument: (document) => {
        documents.push(document.url)
      }
    })

    expect(documents).toEqual(['https://docs.example.com/start', 'https://docs.example.com/guide'])
    expect(fetched).toContain('https://docs.example.com/pages.xml')
    expect(fetched).not.toContain('https://docs.example.com/from-page')
  })
})

describe('Sitemap 权威清单抓取', () => {
  it('普通站点遵守并发上限并完成清单', async () => {
    let release = (): void => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const started: string[] = []
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      if (url.endsWith('/sitemap.xml')) {
        return new Response('<urlset><url><loc>/one</loc></url><url><loc>/two</loc></url></urlset>')
      }
      started.push(url)
      await gate
      return new Response('<html><title>Page</title><main>Body</main></html>')
    })
    const sleep = vi.fn(async () => undefined)
    const waitIfPaused = vi.fn(async () => undefined)

    const task = crawlHttpSource({
      firstUrl: 'https://docs.example.com/start',
      hostname: 'docs.example.com',
      pageLimit: 3,
      concurrency: 1,
      fetch: fetchImpl,
      sleep,
      waitIfPaused,
      onDocument: () => undefined
    })

    try {
      await vi.waitFor(() => expect(started).toHaveLength(1), { timeout: 5_000 })
    } finally {
      release()
    }
    await expect(task).resolves.toMatchObject({ queued: 3, succeeded: 3 })
  })
})
