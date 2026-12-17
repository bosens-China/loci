import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLocalRuntime } from '@loci/runtime'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runCli } from '../../cli.js'

const dirs: string[] = []

function setupTempEnv(): string {
  const dir = mkdtempSync(join(tmpdir(), 'loci-cli-edit-'))
  dirs.push(dir)
  vi.stubEnv('LOCI_DATA_DIR', dir)
  vi.stubEnv('LOCI_CACHE_DIR', dir)
  vi.stubEnv('LOCI_NO_UPDATE_CHECK', '1')
  return dir
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('loci edit 文档库配置命令', () => {
  it('可修改名称、分类与版本而不触发抓取，且拒绝已移除的机械爬虫参数', async () => {
    const dir = setupTempEnv()
    let sourceId = ''
    const runtime = createLocalRuntime({ dataDir: dir, cacheDir: dir })
    try {
      const created = runtime.createSource({
        name: 'React',
        url: 'https://react.dev/learn'
      })
      sourceId = created.id
    } finally {
      await runtime.close()
    }

    const chunks: string[] = []
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      chunks.push(String(chunk))
      return true
    })

    await runCli([
      'edit',
      sourceId,
      '--name',
      'React 官方文档',
      '--category',
      '前端',
      '--version',
      'v19',
      '--json'
    ])

    const result = JSON.parse(chunks.join('')) as {
      id: string
      name: string
      category: string
      version: string
    }
    expect(result).toMatchObject({
      id: sourceId,
      name: 'React 官方文档',
      category: '前端',
      version: 'v19'
    })

    await expect(runCli(['edit', sourceId, '--mode', 'http', '--json'])).rejects.toThrow()
    await expect(runCli(['edit', sourceId, '--http-concurrency', '4', '--json'])).rejects.toThrow()
  })

  it('缩小收录范围在非交互模式缺少 --yes 时拦截，传 --yes 后生效并裁剪超范围文档', async () => {
    const dir = setupTempEnv()
    let sourceId = ''
    const runtime = createLocalRuntime({ dataDir: dir, cacheDir: dir })
    try {
      const created = runtime.createSource({
        name: 'Docs',
        url: 'https://docs.example.test/guide/start',
        scopePath: '/'
      })
      sourceId = created.id
      runtime.database.saveDocument({
        sourceId,
        url: 'https://docs.example.test/blog/post',
        title: 'Blog',
        markdown: 'blog',
        language: 'en',
        fetchMode: 'http',
        crawledAt: new Date().toISOString()
      })
      runtime.database.saveDocument({
        sourceId,
        url: 'https://docs.example.test/guide/start',
        title: 'Guide',
        markdown: 'guide',
        language: 'en',
        fetchMode: 'http',
        crawledAt: new Date().toISOString()
      })
    } finally {
      await runtime.close()
    }

    await expect(runCli(['edit', sourceId, '--scope', '/guide', '--json'])).rejects.toThrow('--yes')

    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    await runCli(['edit', sourceId, '--scope', '/guide', '--yes', '--json'])

    const verify = createLocalRuntime({ dataDir: dir, cacheDir: dir })
    try {
      const docs = verify.database.listDocuments().filter((d) => d.sourceId === sourceId)
      expect(docs.map((d) => d.url)).toEqual(['https://docs.example.test/guide/start'])
    } finally {
      await verify.close()
    }
  })
})
