import { createLocalRuntime } from '@loci/runtime'
import type { EmbeddingModelId, EmbeddingModelStatus } from '@loci/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as cliRuntime from '../../runtime.js'
import * as ui from '../../ui.js'
import { cliFixture } from './fixture.js'

const cli = cliFixture()

function fakeModelStatus(
  id: EmbeddingModelId,
  overrides: Partial<EmbeddingModelStatus> = {}
): EmbeddingModelStatus {
  return {
    id,
    name: id === 'minilm' ? 'MiniLM' : 'BGE-M3',
    supported: true,
    installed: false,
    downloadBytes: id === 'minilm' ? 23_000_000 : 560_000_000,
    indexed: 0,
    total: 10,
    ...overrides
  }
}

function stubEmbeddings(
  statuses: EmbeddingModelStatus[],
  onInstall?: (id: EmbeddingModelId) => void
) {
  const map = new Map(statuses.map((item) => [item.id, { ...item }]))
  vi.spyOn(cliRuntime, 'createCliRuntime').mockImplementation((detachedCrawl = false) => {
    const base = createLocalRuntime({ detachedCrawl, owner: 'CLI' })
    return {
      ...base,
      embeddings: {
        ...base.embeddings,
        list: () => [...map.values()],
        getStatus: (id: EmbeddingModelId) => map.get(id)!,
        start: (id: EmbeddingModelId) => {
          onInstall?.(id)
          const current = map.get(id)!
          const done: EmbeddingModelStatus = {
            ...current,
            installed: true,
            indexed: current.total
          }
          map.set(id, done)
          return done
        },
        wait: async (id: EmbeddingModelId) => map.get(id)!
      }
    }
  })
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('CLI model install 命令', () => {
  it('无参数在非交互或 --json 模式下直接报错提示指定模型', async () => {
    await expect(cli.json('model', 'install')).rejects.toThrow('请指定要安装的模型')
    await expect(cli.text('model', 'install')).rejects.toThrow('请指定要安装的模型')
  })

  it('单模型返回单对象 JSON，多模型顺序安装并返回数组 JSON', async () => {
    const installedOrder: EmbeddingModelId[] = []
    stubEmbeddings([fakeModelStatus('minilm'), fakeModelStatus('bge-m3')], (id) =>
      installedOrder.push(id)
    )

    const single = await cli.json<EmbeddingModelStatus>('model', 'install', 'minilm')
    expect(single).toMatchObject({ id: 'minilm', installed: true, indexed: 10 })

    const batch = await cli.json<EmbeddingModelStatus[]>(
      'model',
      'install',
      'minilm',
      'bge-m3',
      'minilm'
    )
    expect(batch.map((item) => item.id)).toEqual(['minilm', 'bge-m3'])
    expect(installedOrder).toEqual(['minilm', 'minilm', 'bge-m3'])
  })

  it('无参数在交互终端展示受支持模型多选并默认勾选未安装项', async () => {
    const origIn = process.stdin.isTTY
    const origErr = process.stderr.isTTY
    const origCi = process.env.CI
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true })
    Object.defineProperty(process.stderr, 'isTTY', { value: true, configurable: true })
    delete process.env.CI
    try {
      stubEmbeddings([
        fakeModelStatus('minilm', { installed: true, indexed: 10, total: 10 }),
        fakeModelStatus('bge-m3', { installed: false, indexed: 0, total: 10 })
      ])
      const selectSpy = vi.spyOn(ui, 'selectMany').mockResolvedValue(['bge-m3'])

      const text = await cli.text('model', 'install')
      expect(selectSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          initialValues: ['bge-m3'],
          choices: expect.arrayContaining([
            expect.objectContaining({ value: 'minilm', hint: '可用' }),
            expect.objectContaining({ value: 'bge-m3', hint: '未安装' })
          ])
        })
      )
      expect(text).toContain('bge-m3')
      expect(text).toContain('可用')
    } finally {
      Object.defineProperty(process.stdin, 'isTTY', { value: origIn, configurable: true })
      Object.defineProperty(process.stderr, 'isTTY', { value: origErr, configurable: true })
      if (origCi !== undefined) process.env.CI = origCi
    }
  })
})
