import { describe, expect, it, vi } from 'vitest'
import { inspectSource } from '../source-inspection.js'
import { SsrfBlockedError } from '../ssrf.js'

describe('inspectSource', () => {
  it('根据 llms.txt 统计范围和可选排除后的页面数量', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      if (url === 'https://example.com/llms.txt') {
        return new Response(
          '- [English](/docs/en/start.md)\n- [中文](/docs/zh/start.md)\n- [API](/docs/en/api.md)',
          { status: 200, headers: { 'content-type': 'text/plain' } }
        )
      }
      return new Response('', { status: 404 })
    })

    const result = await inspectSource({
      url: 'https://example.com/docs/start',
      scopePath: '/docs',
      excludePathPattern: '^/docs/zh(?:/|$)',
      fetch: fetchImpl
    })

    expect(result).toMatchObject({
      discovery: 'llms',
      estimateKind: 'exact',
      excludedPages: 1,
      estimatedPages: 2,
      pathGroups: [
        { path: '/docs/en', pages: 2 },
        { path: '/docs/zh', pages: 1 }
      ]
    })
    expect('discoveredPages' in result).toBe(false)
    expect('exceedsHardLimit' in result).toBe(false)
    expect('hardPageLimit' in result).toBe(false)
    expect('hostname' in result).toBe(false)
  })

  it('没有轻量清单时返回 unknown，不递归读取普通页面', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response('', { status: 404 }))

    const result = await inspectSource({
      url: 'https://example.com/guide/start',
      fetch: fetchImpl
    })

    expect(result).toMatchObject({
      discovery: 'unknown',
      estimateKind: 'unknown',
      estimatedPages: null
    })
  })

  it('估算不被产品默认的 1000 页截断', async () => {
    const manifest = Array.from(
      { length: 1500 },
      (_, index) => `- [Page ${String(index)}](/docs/page-${String(index)}.md)`
    ).join('\n')
    const fetchImpl = vi.fn<typeof fetch>(async (input) =>
      String(input) === 'https://example.com/llms.txt'
        ? new Response(manifest, { status: 200 })
        : new Response('', { status: 404 })
    )

    const result = await inspectSource({
      url: 'https://example.com/docs/start',
      scopePath: '/docs',
      fetch: fetchImpl
    })

    expect(result).toMatchObject({
      discovery: 'llms',
      estimateKind: 'exact',
      estimatedPages: 1500
    })
  })

  it('GitHub 只读取仓库和默认分支元数据', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      if (url.endsWith('/repos/openai/example')) {
        return Response.json({ private: false, default_branch: 'main' })
      }
      if (url.endsWith('/branches/main')) return Response.json({ commit: { sha: 'abc123' } })
      return new Response('', { status: 404 })
    })

    const result = await inspectSource({
      url: 'https://github.com/openai/example/tree/main/docs',
      fetch: fetchImpl
    })

    expect(result).toMatchObject({
      url: 'https://github.com/openai/example',
      kind: 'github',
      scopePath: '/docs',
      discovery: 'github',
      estimateKind: 'unknown',
      githubDefaultBranch: 'main',
      githubRevision: 'abc123'
    })
  })

  it('GitHub 使用递归 Git Tree 返回精确目录规模、排除统计与路径分组', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      if (url.endsWith('/repos/openai/example')) {
        return Response.json({ private: false, default_branch: 'main' })
      }
      if (url.endsWith('/branches/main')) return Response.json({ commit: { sha: 'abc123' } })
      if (url.endsWith('/git/trees/abc123?recursive=1')) {
        return Response.json({
          truncated: false,
          tree: [
            { path: 'README.md', type: 'blob' },
            { path: 'docs/en/start.md', type: 'blob' },
            { path: 'docs/en/api.mdx', type: 'blob' },
            { path: 'docs/zh/start.md', type: 'blob' },
            { path: 'docs/en/image.png', type: 'blob' },
            { path: 'docs-old/ignore.md', type: 'blob' }
          ]
        })
      }
      return new Response('', { status: 404 })
    })

    const result = await inspectSource({
      url: 'https://github.com/openai/example/tree/main/docs',
      excludePathPattern: '^/docs/zh(?:/|$)',
      fetch: fetchImpl
    })

    expect(result).toMatchObject({
      url: 'https://github.com/openai/example',
      kind: 'github',
      scopePath: '/docs',
      discovery: 'github',
      estimateKind: 'exact',
      excludedPages: 1,
      estimatedPages: 2,
      pathGroups: [
        { path: '/docs/en', pages: 2 },
        { path: '/docs/zh', pages: 1 }
      ]
    })
  })

  it('GitHub Git Tree 截断时安全回退为 unknown', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      if (url.endsWith('/repos/openai/huge')) {
        return Response.json({ private: false, default_branch: 'main' })
      }
      if (url.endsWith('/branches/main')) return Response.json({ commit: { sha: 'def456' } })
      if (url.endsWith('/git/trees/def456?recursive=1')) {
        return Response.json({
          truncated: true,
          tree: [{ path: 'docs/a.md', type: 'blob' }]
        })
      }
      return new Response('', { status: 404 })
    })

    const result = await inspectSource({
      url: 'https://github.com/openai/huge',
      fetch: fetchImpl
    })

    expect(result).toMatchObject({
      discovery: 'github',
      estimateKind: 'unknown',
      estimatedPages: null,
      pathGroups: []
    })
  })

  it('网页缺少清单时抓取入口页链接并按范围返回下界目录分组', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      if (url === 'https://example.com/docs/start') {
        return new Response(
          `<html><title>Docs</title><body><nav>
            <a href="/docs/guide/install">Install</a>
            <a href="/docs/guide/config">Config</a>
            <a href="/docs/api/client">Client</a>
            <a href="/blog/news">Blog</a>
            <a href="https://other.example.com/docs/x">External</a>
          </nav><main><h1>Start</h1></main></body></html>`,
          { status: 200, headers: { 'content-type': 'text/html' } }
        )
      }
      return new Response('', { status: 404 })
    })

    const result = await inspectSource({
      url: 'https://example.com/docs/start',
      scopePath: '/docs',
      fetch: fetchImpl
    })

    expect(result).toMatchObject({
      discovery: 'pages',
      estimateKind: 'lower_bound',
      estimatedPages: 4,
      pathGroups: [
        { path: '/docs/guide', pages: 2 },
        { path: '/docs/api', pages: 1 },
        { path: '/docs/start', pages: 1 }
      ]
    })
  })

  it('网页子路径自动收敛并回退到 robots.txt Sitemap 或入口页链接', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      if (url === 'https://nodejs.org/llms.txt') {
        return new Response('- [Docs](/docs/intro.md)', { status: 200 })
      }
      if (url === 'https://nodejs.org/api/') {
        return new Response(
          `<html><title>Node.js API - Node.js API</title><body><main>
            <a href="/api/fs.html">File System</a>
            <a href="/api/path.html">Path</a>
            <a href="/blog/post">Blog</a>
          </main></body></html>`,
          { status: 200, headers: { 'content-type': 'text/html' } }
        )
      }
      if (url === 'https://git.example.com/robots.txt') {
        return new Response('User-agent: *\nSitemap: https://git.example.com/docs-sitemap.xml\n', {
          status: 200
        })
      }
      if (url === 'https://git.example.com/docs-sitemap.xml') {
        return new Response(
          '<urlset><url><loc>https://git.example.com/docs/git-commit</loc></url><url><loc>https://git.example.com/book/ch1</loc></url></urlset>',
          { status: 200 }
        )
      }
      return new Response('', { status: 404 })
    })

    const apiResult = await inspectSource({
      url: 'https://nodejs.org/api/',
      fetch: fetchImpl
    })
    expect(apiResult).toMatchObject({
      scopePath: '/api',
      discovery: 'pages',
      title: 'Node.js API',
      estimatedPages: 3
    })

    const robotsResult = await inspectSource({
      url: 'https://git.example.com/docs',
      fetch: fetchImpl
    })
    expect(robotsResult).toMatchObject({
      scopePath: '/docs',
      discovery: 'sitemap',
      estimatedPages: 1
    })
  })

  it('公网域名解析到回环地址时 inspectSource 直接抛出 SsrfBlockedError', async () => {
    const lookup = vi.fn(async () => ['127.0.0.1'])
    await expect(
      inspectSource({
        url: 'https://public.example.com/docs',
        lookup
      })
    ).rejects.toBeInstanceOf(SsrfBlockedError)
    expect(lookup).toHaveBeenCalled()
  })
})
