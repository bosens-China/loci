import { createServer } from 'node:http'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { withRuntime } from '../../command-runtime.js'
import { cliFixture } from './fixture.js'

const cli = cliFixture()

it('更新和复用已有库会在裁剪正文前要求确认，TTY 下传入 --json 也会直接拒绝交互确认', async () => {
  const server = createServer((_request, response) =>
    response.end('<main><h1>Guide</h1><p>guide content</p></main>')
  )
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('测试监听失败')
  const origin = `http://127.0.0.1:${address.port}`
  const url = origin + '/guide'
  const origIn = process.stdin.isTTY
  const origErr = process.stderr.isTTY
  const origCi = process.env.CI
  try {
    const source = await withRuntime((r) => {
      const library = r.createSource({ url, mode: 'http' })
      r.database.saveDocument({
        sourceId: library.id,
        url: origin + '/outside',
        title: 'Outside',
        markdown: 'outsidetoken',
        language: 'en',
        fetchMode: 'http',
        crawledAt: new Date().toISOString()
      })
      r.database.saveDocument({
        sourceId: library.id,
        url: origin + '/guide/private',
        title: 'Excluded',
        markdown: 'excludedtoken',
        language: 'en',
        fetchMode: 'http',
        crawledAt: new Date().toISOString()
      })
      return library
    })
    const update = ['update', source.id, '--exclude', '^/outside$', '--pages', url, '--wait']
    // 模拟交互式 TTY，验证 crawl 与 data 均显式传递 isJsonOutput(command) 给 confirmWrite
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true })
    Object.defineProperty(process.stderr, 'isTTY', { value: true, configurable: true })
    delete process.env.CI
    await expect(cli.json(...update)).rejects.toThrow('--yes')
    const backupPath = join(cli.root(), 'tty-check.zip')
    await cli.json('data', 'export', backupPath)
    await expect(cli.json('data', 'export', backupPath)).rejects.toThrow('--yes')
    await expect(cli.json('data', 'clear-documents')).rejects.toThrow('--yes')

    expect(await cli.json('search', 'outsidetoken')).toMatchObject({ total: 1 })
    expect(await cli.json(...update, '--yes')).toMatchObject([{ status: 'completed' }])
    expect(await cli.json('search', 'outsidetoken')).toMatchObject({ total: 0 })

    const fetch = ['fetch', url, '--exclude', '^/guide/private$', '--pages', '--wait']
    await expect(cli.json(...fetch)).rejects.toThrow('--yes')
    expect(await cli.json('search', 'excludedtoken')).toMatchObject({ total: 1 })
    expect(await cli.json(...fetch, '--yes')).toMatchObject([{ status: 'completed' }])
    expect(await cli.json('search', 'excludedtoken')).toMatchObject({ total: 0 })
  } finally {
    Object.defineProperty(process.stdin, 'isTTY', { value: origIn, configurable: true })
    Object.defineProperty(process.stderr, 'isTTY', { value: origErr, configurable: true })
    if (origCi !== undefined) process.env.CI = origCi
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
