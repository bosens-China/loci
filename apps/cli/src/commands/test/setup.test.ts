import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createLocalRuntime } from '@loci/runtime'
import type { AgentIntegrationActionResult, AgentIntegrationStatus } from '@loci/shared'
import { describe, expect, it, vi } from 'vitest'
import { resolveCliPluginResourceDir } from '../../plugin-resources.js'
import * as cliRuntime from '../../runtime.js'
import * as ui from '../../ui.js'
import { cliFixture } from './fixture.js'

const cli = cliFixture()

/** 构造与 os.homedir() 隔离的真实运行时，避免宿主机 /Applications 或全局 CLI 干扰探测结果。 */
function stubIsolatedAgentHome(agentHome: string): void {
  mkdirSync(agentHome, { recursive: true })
  vi.spyOn(cliRuntime, 'createCliRuntime').mockImplementation((detachedCrawl = false) =>
    createLocalRuntime({
      detachedCrawl,
      owner: 'CLI',
      agentIntegration: {
        pluginBuildDir: resolveCliPluginResourceDir(),
        homeDir: agentHome
      }
    })
  )
}

// AgentWeave 1.x 按可执行文件探测客户端，残留配置目录不代表已安装。
function addClientExecutable(home: string, client: 'cursor' | 'pi'): void {
  const bin = join(home, '.local', 'bin')
  mkdirSync(bin, { recursive: true })
  const name = process.platform === 'win32' ? client + '.cmd' : client
  writeFileSync(join(bin, name), '', { mode: 0o755 })
}

describe('CLI setup 命令', () => {
  it('支持单客户端接入、幂等重复执行、父级 --json 状态查询与确认后移除', async () => {
    const first = await cli.json<AgentIntegrationActionResult>('setup', 'cursor')
    expect(first).toMatchObject({
      action: 'setup',
      changed: true,
      status: {
        client: 'cursor',
        status: 'installed'
      }
    })
    expect(first.status.paths.length).toBeGreaterThan(0)

    const second = await cli.json<AgentIntegrationActionResult>('setup', 'cursor')
    expect(second).toMatchObject({
      action: 'setup',
      changed: false,
      status: {
        client: 'cursor',
        status: 'installed'
      }
    })

    const statusRaw = await cli.text('setup', '--json', 'status', 'cursor')
    expect(statusRaw.trim().split('\n')).toHaveLength(1)
    expect(JSON.parse(statusRaw)).toMatchObject({
      client: 'cursor',
      status: 'installed'
    })

    const allStatuses = await cli.json<AgentIntegrationStatus[]>('setup', 'status')
    expect(allStatuses.map((item) => item.client)).toEqual([
      'codex',
      'claude',
      'cursor',
      'antigravity',
      'pi'
    ])

    await expect(cli.json('setup', 'remove', 'cursor')).rejects.toThrow('--yes')
    const removed = await cli.json<AgentIntegrationActionResult>(
      'setup',
      'remove',
      'cursor',
      '--yes'
    )
    expect(removed).toMatchObject({
      action: 'remove',
      changed: true,
      status: {
        client: 'cursor',
        status: 'missing'
      }
    })
  })

  it('setup --all 在无可用客户端时干净返回，并仅接入已检测且可用的客户端', async () => {
    const agentHome = join(cli.root(), 'agent-home')
    stubIsolatedAgentHome(agentHome)

    const empty = await cli.json<{
      targets: string[]
      results: AgentIntegrationActionResult[]
      failures: Array<{ client: string; error: string }>
    }>('setup', '--all')
    expect(empty).toEqual({ targets: [], results: [], failures: [] })
    expect(process.exitCode).toBeUndefined()

    addClientExecutable(agentHome, 'cursor')
    addClientExecutable(agentHome, 'pi')
    mkdirSync(join(agentHome, '.codex'), { recursive: true })

    const result = await cli.json<{
      targets: string[]
      results: AgentIntegrationActionResult[]
      failures: Array<{ client: string; error: string }>
    }>('setup', '--all')
    expect(result.targets).toEqual(['cursor', 'pi'])
    expect(result.failures).toEqual([])
    expect(result.results.map((item) => item.status.client)).toEqual(['cursor', 'pi'])
    expect(result.results.every((item) => item.status.status === 'installed')).toBe(true)
    expect(process.exitCode).toBeUndefined()
  })

  it('拒绝已移除的历史别名 claude-code，并拒绝同时传入客户端与 --all', async () => {
    const agentHome = join(cli.root(), 'claude-home')
    stubIsolatedAgentHome(agentHome)

    await expect(cli.json('setup', 'status', 'claude-code')).rejects.toThrow(
      '不支持的 Agent 客户端'
    )
    await expect(cli.json('setup', 'remove', 'claude-code', '--yes')).rejects.toThrow(
      '不支持的 Agent 客户端'
    )
    await expect(cli.json('setup', 'cursor', '--all')).rejects.toThrow('--all')
    await expect(cli.json('setup', 'remove', 'cursor', '--all')).rejects.toThrow('--all')
  })

  it('支持多客户端批量接入/移除、中文状态文本及空移除直接返回', async () => {
    const agentHome = join(cli.root(), 'multi-home')
    stubIsolatedAgentHome(agentHome)

    // 无任何已接入客户端时直接友好返回，不进入确认或报错
    expect(await cli.json('setup', 'remove')).toEqual({ targets: [], results: [] })
    expect((await cli.text('setup', 'remove')).trim()).toBe('当前没有已接入的客户端')

    const batch = await cli.json<{
      targets: string[]
      results: AgentIntegrationActionResult[]
      failures: Array<{ client: string; error: string }>
    }>('setup', 'cursor', 'pi', 'cursor')
    expect(batch.targets).toEqual(['cursor', 'pi'])
    expect(batch.failures).toEqual([])
    expect(batch.results.every((item) => item.status.status === 'installed')).toBe(true)

    // 人类文本展示中文状态标签，--json 仍保留原始枚举
    const statusText = await cli.text('setup', 'status', 'cursor')
    expect(statusText).toContain('已接入')
    expect(statusText).not.toContain('installed')
    expect(await cli.json<AgentIntegrationStatus>('setup', 'status', 'cursor')).toMatchObject({
      client: 'cursor',
      status: 'installed'
    })

    await expect(cli.json('setup', 'remove', 'cursor', 'pi')).rejects.toThrow('--yes')
    const removedBatch = await cli.json<{
      targets: string[]
      results: AgentIntegrationActionResult[]
      failures: Array<{ client: string; error: string }>
    }>('setup', 'remove', 'cursor', 'pi', '--yes')
    expect(removedBatch.targets).toEqual(['cursor', 'pi'])
    expect(removedBatch.failures).toEqual([])
    expect(removedBatch.results.every((item) => item.status.status === 'missing')).toBe(true)

    // 重新接入后使用 remove --all --yes 一次性移除
    await cli.json('setup', 'cursor', 'antigravity')
    await expect(cli.json('setup', 'remove', '--all')).rejects.toThrow('--yes')
    const removedAll = await cli.json<{
      targets: string[]
      results: AgentIntegrationActionResult[]
    }>('setup', 'remove', '--all', '--yes')
    expect(removedAll.targets).toEqual(['cursor', 'antigravity'])
  })

  it('无参数交互多选默认勾选已检测可用客户端，移除时仅列出可移除项', async () => {
    const agentHome = join(cli.root(), 'interactive-home')
    stubIsolatedAgentHome(agentHome)
    addClientExecutable(agentHome, 'cursor')

    const selectSpy = vi.spyOn(ui, 'selectMany').mockResolvedValueOnce(['cursor'])
    const setupText = await cli.text('setup')
    expect(selectSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        initialValues: ['cursor'],
        choices: expect.arrayContaining([
          expect.objectContaining({ value: 'cursor', hint: '已检测到 · 未接入' })
        ])
      })
    )
    expect(setupText).toContain('Cursor (cursor): 已接入')

    selectSpy.mockResolvedValueOnce(['cursor'])
    const confirmSpy = vi.spyOn(ui, 'confirmWrite').mockResolvedValueOnce(undefined)
    const removeText = await cli.text('setup', 'remove')
    expect(selectSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        choices: [expect.objectContaining({ value: 'cursor' })],
        initialValues: ['cursor']
      })
    )
    expect(confirmSpy).toHaveBeenCalledWith('移除 Cursor 的 Loci 接入配置？', undefined, false)
    expect(removeText).toContain('Cursor (cursor): 未接入')
  })
})
