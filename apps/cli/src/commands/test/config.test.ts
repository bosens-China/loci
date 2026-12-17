import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { cliFixture } from './fixture.js'

const cli = cliFixture()

it('仅暴露 theme 配置，拒绝旧版爬虫旋钮和域名策略子命令', async () => {
  expect((await cli.text('config')).trim()).toBe('theme\tauto')
  expect(await cli.json('config')).toEqual({ theme: 'auto' })
  expect((await cli.text('config', 'set', 'theme', 'dark')).trim()).toBe('theme\tdark')
  expect(await cli.json('config', 'set', 'theme', 'dark')).toEqual({ theme: 'dark' })
  expect(await cli.json('config')).toEqual({ theme: 'dark' })

  const parentConfigJson = await cli.text('config', '--json', 'list')
  expect(parentConfigJson.trim().split('\n')).toHaveLength(1)
  expect(JSON.parse(parentConfigJson)).toEqual({ theme: 'dark' })

  await expect(cli.json('config', 'set', 'theme', 'sepia')).rejects.toThrow('auto、light、dark')
  await expect(cli.json('config', 'set', 'http-concurrency', '4')).rejects.toThrow('未知设置')
  await expect(cli.json('config', 'set', 'max-retries', '5')).rejects.toThrow('未知设置')
  await expect(cli.json('config', 'domain', 'list')).rejects.toThrow()
  await expect(cli.json('browser', 'status')).rejects.toThrow()
})

it('独立 CLI 进程并发写入 theme 配置保持一致性', async () => {
  await cli.json('config')
  const entry = fileURLToPath(new URL('../../index.ts', import.meta.url))
  const run = (...args: string[]) =>
    promisify(execFile)(process.execPath, ['--import', 'tsx', entry, 'config', ...args, '--json'])
  await Promise.all([run('set', 'theme', 'dark'), run('set', 'theme', 'light')])
  const result = await cli.json<{ theme: string }>('config')
  expect(['dark', 'light']).toContain(result.theme)
}, 20000)
