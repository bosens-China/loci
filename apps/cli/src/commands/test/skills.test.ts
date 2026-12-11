import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { cliFixture } from './fixture.js'

const cli = cliFixture()
it('按项目免确认安装 Skill，移除与清空仍需确认', async () => {
  const args = ['--project', cli.root(), '--agent', 'universal']
  await cli.json('skills', 'add', ...args)
  const path = join(cli.root(), '.agents/skills/use-loci/SKILL.md')
  expect(existsSync(path)).toBe(true)
  expect(await cli.json('skills', 'list', ...args)).toMatchObject([
    { name: 'use-loci', scope: 'project', status: 'current' }
  ])
  await expect(cli.json('skills', 'remove', ...args)).rejects.toThrow('--yes')
  await expect(cli.json('skills', 'clear', ...args)).rejects.toThrow('--yes')
  await cli.json('skills', 'clear', ...args, '--yes')
  expect(existsSync(path)).toBe(false)
})
it('全局接入支持父级 --json 查询、免确认同步 Rules 与确认后移除', async () => {
  const rules = join(cli.root(), 'home/.codex/AGENTS.md')
  expect(await cli.json('setup', 'codex')).toMatchObject({ changed: true, overall: 'ready' })
  expect(await cli.json('setup', 'codex')).toMatchObject({ changed: false, overall: 'ready' })
  const statusRaw = await cli.text('setup', '--json', 'status', 'codex')
  expect(statusRaw.trim().split('\n')).toHaveLength(1)
  expect(JSON.parse(statusRaw)).toMatchObject({
    components: [
      { component: 'skill', status: 'current' },
      { component: 'rules', status: 'current' }
    ]
  })
  expect(readFileSync(rules, 'utf8')).toContain('loci')
  await expect(cli.json('setup', 'remove', 'codex')).rejects.toThrow('--yes')
  await cli.json('setup', 'remove', 'codex', '--yes')
  expect(await cli.json('setup', 'status', 'codex')).toMatchObject({ overall: 'missing' })
  expect(await cli.json('setup', 'rules', 'codex')).toMatchObject({
    status: 'current',
    path: rules
  })
})
