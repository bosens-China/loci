import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createEmbeddingBackend } from '../embedding-assets.js'
import { EMBEDDING_MODELS } from '../embedding-catalog.js'

let root: string | undefined
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  if (root) rmSync(root, { recursive: true, force: true })
})

it('续传只接受正确的位置，校验失败不会发布模型', async () => {
  root = mkdtempSync(join(tmpdir(), 'loci-model-assets-'))
  const engine = join(root, 'embeddings', `engine-1.31.1-0.2.0-${process.platform}-${process.arch}`)
  const directory = join(root, 'embeddings', 'test-hash')
  mkdirSync(engine, { recursive: true })
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(engine, 'ready'), '')
  writeFileSync(join(directory, 'tokenizer.json.partial'), 'tok')
  const asset = (path: string, content: string) => ({
    path,
    bytes: content.length,
    sha256: createHash('sha256').update(content).digest('hex')
  })
  const model = {
    ...EMBEDDING_MODELS.minilm,
    key: 'test-hash',
    tokenizer: asset('tokenizer.json', 'tokenizer'),
    weight: asset('model.onnx', 'model')
  }
  let tokenizerRange: string | undefined
  let validWeight = false
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/tokenizer.json')) {
      tokenizerRange = new Headers(init.headers).get('Range') ?? undefined
      return new Response('enizer', { status: 206, headers: { 'content-range': 'bytes 3-8/9' } })
    }
    return new Response(validWeight ? 'model' : 'other')
  })
  const backend = createEmbeddingBackend(root)
  const signal = new AbortController().signal
  await expect(backend.install(model, signal, () => undefined)).rejects.toThrow('校验')
  expect(tokenizerRange).toBe('bytes=3-')
  expect(readFileSync(join(directory, 'tokenizer.json'), 'utf8')).toBe('tokenizer')
  expect(backend.isInstalled(model)).toBe(false)

  validWeight = true
  await backend.install(model, signal, () => undefined)
  expect(backend.isInstalled(model)).toBe(true)
})

it('支持镜像环境变量覆盖，HTTP 416 自动清理失效续传文件并替换不完整引擎目录', async () => {
  if (process.platform === 'win32') return
  root = mkdtempSync(join(tmpdir(), 'loci-model-mirror-'))
  const binDir = join(root, 'bin')
  const npmArgsFile = join(root, 'npm-args.json')
  mkdirSync(binDir, { recursive: true })
  const fakeNpm = join(binDir, 'npm')
  writeFileSync(
    fakeNpm,
    `#!${process.execPath}\nimport { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(npmArgsFile)}, JSON.stringify(process.argv.slice(2)))\n`
  )
  chmodSync(fakeNpm, 0o755)

  const engine = join(root, 'embeddings', `engine-1.31.1-0.2.0-${process.platform}-${process.arch}`)
  const directory = join(root, 'embeddings', 'mirror-hash')
  mkdirSync(join(engine, 'node_modules'), { recursive: true })
  writeFileSync(join(engine, 'leftover.txt'), 'broken')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'tokenizer.json.partial'), 'stale')

  vi.stubEnv('PATH', `${binDir}${delimiter}${process.env.PATH ?? ''}`)
  vi.stubEnv('NPM_CONFIG_REGISTRY', 'https://npm.mirror.test')
  vi.stubEnv('HF_ENDPOINT', 'https://hf.mirror.test/')

  const asset = (path: string, content: string) => ({
    path,
    bytes: content.length,
    sha256: createHash('sha256').update(content).digest('hex')
  })
  const model = {
    ...EMBEDDING_MODELS.minilm,
    key: 'mirror-hash',
    tokenizer: asset('tokenizer.json', 'tokenizer'),
    weight: asset('model.onnx', 'model')
  }
  const requestedUrls: string[] = []
  const ranges: Array<string | null> = []
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    requestedUrls.push(url)
    const range = new Headers(init?.headers).get('Range')
    ranges.push(range)
    if (url.endsWith('/tokenizer.json') && range) {
      return new Response('', { status: 416 })
    }
    return new Response(url.endsWith('/tokenizer.json') ? 'tokenizer' : 'model')
  })

  const backend = createEmbeddingBackend(root)
  await backend.install(model, new AbortController().signal, () => undefined)
  expect(backend.isInstalled(model)).toBe(true)
  expect(existsSync(join(engine, 'leftover.txt'))).toBe(false)
  expect(existsSync(join(directory, 'tokenizer.json.partial'))).toBe(false)
  expect(ranges.slice(0, 2)).toEqual(['bytes=5-', null])
  expect(requestedUrls[0]).toMatch(/^https:\/\/hf\.mirror\.test\/[^/]/u)
  expect(JSON.parse(readFileSync(npmArgsFile, 'utf8'))).toContain(
    '--registry=https://npm.mirror.test'
  )
})
