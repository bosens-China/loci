import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { cliFixture } from './fixture.js'

const cli = cliFixture()
it('browser status 与 uninstall 支持父级和子命令 --json 输出', async () => {
  expect(await cli.json('browser', 'status')).toMatchObject({
    installed: false,
    launchable: false,
    executablePath: expect.stringContaining(join(cli.root(), 'cache', 'playwright')),
    playwrightVersion: expect.any(String)
  })
  expect(process.exitCode).toBe(3)

  const parentJson = JSON.parse(await cli.text('browser', '--json', 'status')) as unknown
  expect(parentJson).toMatchObject({ installed: false, launchable: false })

  mkdirSync(join(cli.root(), 'cache', 'playwright', '.links'), { recursive: true })
  await expect(cli.json('browser', 'uninstall')).rejects.toThrow('--yes')
  const uninstallRaw = await cli.text('browser', 'uninstall', '--yes', '--json')
  expect(uninstallRaw.trim().split('\n')).toHaveLength(1)
  expect(JSON.parse(uninstallRaw)).toMatchObject({
    installed: false,
    launchable: false,
    executablePath: expect.stringContaining(join(cli.root(), 'cache', 'playwright'))
  })
})
