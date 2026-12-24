import { describe, expect, it } from 'vitest'
import {
  discoverLlmsManifest,
  extractLlmsManifestTitle,
  fetchMarkdownPage,
  parseLlmsTxt
} from '../llms.js'
import { SsrfBlockedError } from '../ssrf.js'

describe('parseLlmsTxt & extractLlmsManifestTitle', () => {
  it('默认过滤 llms-full/small/ctx.txt 整站聚合转储文件', () => {
    const manifest = [
      '# Hono - Web framework built on Web Standards',
      '- [Quick Start](/docs/getting-started/basic)',
      '- [Full Docs](/llms-full.txt)',
      '- [Tiny Docs](/docs/llms-small.txt)',
      '- [Context](/llms-ctx.txt)'
    ].join('\n')
    const entries = parseLlmsTxt(manifest, 'https://hono.dev/llms.txt', 'hono.dev', '/')
    expect(entries.map((item) => item.url)).toEqual(['https://hono.dev/docs/getting-started/basic'])
    expect(extractLlmsManifestTitle(manifest)).toBe('Hono')
  })

  it('嵌套 llms.txt 触发 SsrfBlockedError 时向上抛出而不吞掉', async () => {
    await expect(
      discoverLlmsManifest('https://public.example.com/', 'public.example.com', '/', 10, {
        fetchImpl: async (input) => {
          const url = String(input)
          if (url === 'https://public.example.com/llms.txt') {
            return new Response('- [Sub](/sub/llms.txt)', {
              status: 200,
              headers: { 'content-type': 'text/plain' }
            })
          }
          throw new SsrfBlockedError('禁止访问内网地址')
        }
      })
    ).rejects.toBeInstanceOf(SsrfBlockedError)
  })
})

describe('fetchMarkdownPage', () => {
  it('使用 Markdown 首标题替换 llms.txt 的 Untitled 占位名', async () => {
    const markdown = [
      '---',
      'url: /api-proxy/base/app/app-event/onError.md',
      '---',
      '',
      '## mpx.onError(function listener)',
      '',
      '监听小程序错误事件。'
    ].join('\n')

    const result = await fetchMarkdownPage(
      {
        title: 'Untitled',
        url: 'https://mpxjs.cn/api-proxy/base/app/app-event/onError.md'
      },
      { fetchImpl: async () => new Response(markdown) }
    )

    expect(result.page?.title).toBe('mpx.onError(function listener)')
    expect(result.page?.markdown).toBe(markdown)
  })

  it('保留 llms.txt 中有意义的条目名称', async () => {
    const result = await fetchMarkdownPage(
      { title: '快速开始', url: 'https://docs.example.com/start.md' },
      { fetchImpl: async () => new Response('# Installation') }
    )

    expect(result.page?.title).toBe('快速开始')
  })

  it('占位名且正文无标题时回退到 URL 文件名', async () => {
    const result = await fetchMarkdownPage(
      { title: 'Untitled', url: 'https://docs.example.com/reference/client-api.md' },
      { fetchImpl: async () => new Response('只有正文。') }
    )

    expect(result.page?.title).toBe('client-api')
  })
})
