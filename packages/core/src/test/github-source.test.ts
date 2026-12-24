import { Buffer } from 'node:buffer'
import { describe, expect, it, vi } from 'vitest'
import * as yazl from 'yazl'
import {
  crawlGithubSource,
  extractMarkdownDocumentTitle,
  type GithubSourceOptions
} from '../github-source.js'
import { GithubLimitError } from '../github-limits.js'

const repository = {
  owner: 'vuejs',
  repo: 'docs',
  url: 'https://github.com/vuejs/docs',
  identity: 'github:vuejs/docs'
}

describe('crawlGithubSource', () => {
  it('streams a ZIP and preserves paths while rewriting Markdown links', async () => {
    const archive = await createZip({
      'docs-abc123/README.md': '# Home\n\n[Guide](guide/start.md)',
      'docs-abc123/guide/start.md': '# Start\n\n![Logo](../public/logo.png)',
      'docs-abc123/lfs.md': 'version https://git-lfs.github.com/spec/v1\noid sha256:abc\nsize 42\n',
      'docs-abc123/public/logo.png': 'image'
    })
    const onProgress = vi.fn()
    const result = await crawlGithubSource({
      ...baseOptions(fetchSequence(archive)),
      onProgress
    })

    expect(result.revision).toBe('abc123')
    expect(result.defaultBranch).toBe('main')
    expect(result.documents.map((document) => document.relativePath)).toEqual([
      'README.md',
      'guide/start.md'
    ])
    expect(result.documents[0]?.title).toBe('Home')
    expect(result.documents[0]?.markdown).toContain(
      'https://github.com/vuejs/docs/blob/abc123/guide/start.md'
    )
    expect(result.documents[1]?.markdown).toContain(
      'https://raw.githubusercontent.com/vuejs/docs/abc123/public/logo.png'
    )
    expect(result.progress).toMatchObject({ succeeded: 2, failed: 1, limitReached: false })
    expect(result.progress.failures?.[0]?.reason).toBe('git_lfs_unsupported')
  })

  it('skips downloading an unchanged or already blocked revision', async () => {
    const unchangedFetch = fetchSequence(Buffer.alloc(0))
    const unchanged = await crawlGithubSource({
      ...baseOptions(unchangedFetch),
      previousRevision: 'abc123'
    })
    expect(unchanged.unchanged).toBe(true)

    const blockedFetch = fetchSequence(Buffer.alloc(0))
    await expect(
      crawlGithubSource({
        ...baseOptions(blockedFetch),
        archiveLimitBytes: 10,
        blocked: { revision: 'abc123', kind: 'archive', limitBytes: 10 }
      })
    ).rejects.toBeInstanceOf(GithubLimitError)
  })

  it('includes MDX files without applying Markdown link rewriting', async () => {
    const mdx = '<Guide href="./next.mdx" />\n\n[Start](./start.mdx)\n'
    const archive = await createZip({
      'docs-abc123/README.MD': '# Home',
      'docs-abc123/guides/intro.MDX': mdx,
      'docs-abc123/src/component.tsx': 'export const Component = () => null'
    })

    const result = await crawlGithubSource(baseOptions(fetchSequence(archive)))

    expect(result.documents.map((document) => document.relativePath)).toEqual([
      'README.MD',
      'guides/intro.MDX'
    ])
    expect(result.documents[1]?.markdown).toBe(mdx)
  })

  it('rejects an archive from its declared download size before reading the body', async () => {
    const fetchImpl = fetchSequence(Buffer.from('large'), { 'content-length': '100' })
    await expect(
      crawlGithubSource({ ...baseOptions(fetchImpl), archiveLimitBytes: 10 })
    ).rejects.toMatchObject({ kind: 'archive', revision: 'abc123', limitBytes: 10 })
  })

  it('stops a GitHub download when the caller cancels', async () => {
    const controller = new AbortController()
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ private: false, default_branch: 'main' }, { status: 200 })
      )
      .mockResolvedValueOnce(Response.json({ commit: { sha: 'abc123' } }, { status: 200 }))
      .mockImplementationOnce(
        async () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start(stream) {
                stream.enqueue(new Uint8Array([1, 2, 3]))
                controller.abort(new Error('用户取消同步'))
              }
            })
          )
      )

    await expect(
      crawlGithubSource({
        ...baseOptions(fetchImpl),
        signal: controller.signal
      })
    ).rejects.toThrow('用户取消同步')
  })

  it('filters Markdown files by scopePath and excludePathPattern before counting pageLimit', async () => {
    const archive = await createZip({
      'docs-abc123/README.md': '# Root',
      'docs-abc123/docs-old/legacy.md': '# Legacy',
      'docs-abc123/docs/zh/intro.md': '# 中文',
      'docs-abc123/docs/en/start.md': '# Start',
      'docs-abc123/docs/en/api.mdx': '# API',
      'docs-abc123/docs/en/extra.md': '# Extra'
    })

    const result = await crawlGithubSource({
      ...baseOptions(fetchSequence(archive)),
      scopePath: '/docs',
      excludePathPattern: '^/docs/zh(?:/|$)',
      pageLimit: 2
    })

    expect(result.documents.map((doc) => doc.relativePath)).toEqual([
      'docs/en/start.md',
      'docs/en/api.mdx'
    ])
    expect(result.progress).toMatchObject({
      succeeded: 2,
      failed: 0,
      limitReached: true
    })
  })
  it('extracts document title from frontmatter or first H1 before falling back to basename', async () => {
    const archive = await createZip({
      'docs-abc123/docs/frontmatter.md': '---\ntitle: "Frontmatter Title"\n---\n\n# Heading',
      'docs-abc123/docs/heading.md': '# Loci 产品 PRD\n\n正文内容',
      'docs-abc123/docs/plain.md': '只有正文，没有标题。'
    })
    const result = await crawlGithubSource(baseOptions(fetchSequence(archive)))
    expect(result.documents.map((doc) => [doc.relativePath, doc.title])).toEqual([
      ['docs/frontmatter.md', 'Frontmatter Title'],
      ['docs/heading.md', 'Loci 产品 PRD'],
      ['docs/plain.md', 'plain.md']
    ])
  })

  it('extractMarkdownDocumentTitle 免疫超长空白 frontmatter 行的二次方 ReDoS', () => {
    const evil = `---\ntitle: a${' '.repeat(35_000)}b\n---\n\n# Safe Heading\n`
    const started = Date.now()
    expect(extractMarkdownDocumentTitle(evil, 'fallback.md')).toBe('Safe Heading')
    expect(Date.now() - started).toBeLessThan(500)
  })

  it('区分 GitHub API 403/429 速率限制与普通 403 报错', async () => {
    const resetUnix = 1_767_225_600
    const rateLimitedByHeader = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ message: 'Forbidden' }), {
        status: 403,
        headers: {
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': String(resetUnix)
        }
      })
    )
    await expect(crawlGithubSource(baseOptions(rateLimitedByHeader))).rejects.toThrow(
      `GitHub 匿名 API 请求已触发速率限制（HTTP 403），预计恢复时间 ${new Date(resetUnix * 1000).toISOString()}，可稍后重试或改用项目官方文档站 URL`
    )

    const rateLimitedByBody = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'API rate limit exceeded for IP' }), { status: 403 })
      )
    await expect(crawlGithubSource(baseOptions(rateLimitedByBody))).rejects.toThrow(
      'GitHub 匿名 API 请求已触发速率限制（HTTP 403），可稍后重试或改用项目官方文档站 URL'
    )

    const ordinary403 = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ message: 'Repository access blocked' }), {
        status: 403,
        headers: { 'x-ratelimit-remaining': '50' }
      })
    )
    await expect(crawlGithubSource(baseOptions(ordinary403))).rejects.toThrow(
      '读取 GitHub 仓库信息失败：HTTP 403'
    )

    const before429 = Date.now()
    const secondary429 = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ message: 'Secondary limit triggered' }), {
        status: 429,
        headers: { 'retry-after': '120' }
      })
    )
    let error429Message = ''
    try {
      await crawlGithubSource(baseOptions(secondary429))
    } catch (error) {
      error429Message = error instanceof Error ? error.message : String(error)
    }
    const after429 = Date.now()
    expect(error429Message).toContain('HTTP 429')
    const matchedIso = /预计恢复时间 ([0-9T:.Z-]+)/u.exec(error429Message)?.[1]
    expect(matchedIso).toBeTruthy()
    const resetMs = Date.parse(matchedIso!)
    expect(resetMs).toBeGreaterThanOrEqual(before429 + 119_000)
    expect(resetMs).toBeLessThanOrEqual(after429 + 121_000)
  })
})

function baseOptions(fetchImpl: typeof fetch): GithubSourceOptions {
  return { repository, pageLimit: 1000, fetch: fetchImpl }
}

function fetchSequence(archive: Buffer, headers?: HeadersInit): typeof fetch {
  return vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ private: false, default_branch: 'main' }, { status: 200 })
    )
    .mockResolvedValueOnce(Response.json({ commit: { sha: 'abc123' } }, { status: 200 }))
    .mockResolvedValueOnce(new Response(Uint8Array.from(archive).buffer, { status: 200, headers }))
}

function createZip(files: Record<string, string>): Promise<Buffer> {
  const archive = new yazl.ZipFile()
  for (const [path, content] of Object.entries(files)) archive.addBuffer(Buffer.from(content), path)
  archive.end()
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    archive.outputStream.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)))
    archive.outputStream.once('error', reject)
    archive.outputStream.once('end', () => resolve(Buffer.concat(chunks)))
  })
}
