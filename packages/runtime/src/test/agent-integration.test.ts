import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_INTEGRATION_LOCK_RETRY_INTERVAL_MS,
  AGENT_INTEGRATION_LOCK_WAIT_TIMEOUT_MS,
  AgentIntegrationService
} from '../agent-integration.js'
import { acquireRuntimeLock } from '../runtime-lock.js'

const cleanups: string[] = []
const pluginBuildDir = fileURLToPath(new URL('../../../../dist/agentweave', import.meta.url))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  cleanups.splice(0).forEach((path) => rmSync(path, { recursive: true, force: true }))
})

function createService(): {
  root: string
  dataDir: string
  homeDir: string
  service: AgentIntegrationService
} {
  const root = mkdtempSync(join(tmpdir(), 'loci-agent-integration-'))
  cleanups.push(root)
  const dataDir = join(root, 'data')
  const homeDir = join(root, 'home')
  mkdirSync(dataDir, { recursive: true })
  mkdirSync(homeDir, { recursive: true })
  const service = new AgentIntegrationService({ dataDir, homeDir, pluginBuildDir })
  return { root, dataDir, homeDir, service }
}

/** 在隔离 home/.local/bin 中写入可执行假 CLI，模拟原生插件注册与卸载。 */
function installFakeNativeCli(homeDir: string, cli: 'codex' | 'claude'): string {
  const binDir = join(homeDir, '.local', 'bin')
  mkdirSync(binDir, { recursive: true })
  const binPath = join(binDir, cli)
  const script =
    cli === 'codex'
      ? `#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const args = process.argv.slice(2)
const home = process.env.CODEX_HOME || path.join(process.env.HOME || process.env.USERPROFILE || ${JSON.stringify(homeDir)}, '.codex')
const configPath = path.join(home, 'config.toml')
fs.mkdirSync(home, { recursive: true })
const read = () => (fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : '')
if (args[0] === 'plugin' && args[1] === 'add') {
  const id = args[2]
  const [name, market] = id.split('@')
  fs.mkdirSync(path.join(home, 'plugins', 'cache', market, name), { recursive: true })
  const header = '[plugins."' + id + '"]'
  const current = read()
  if (!current.includes(header)) fs.writeFileSync(configPath, current + header + '\\nenabled = true\\n', 'utf8')
} else if (args[0] === 'plugin' && args[1] === 'remove') {
  const id = args[2]
  const lines = read().split(/\\r?\\n/)
  const out = []
  let skipping = false
  for (const line of lines) {
    if (line.trim() === '[plugins."' + id + '"]') { skipping = true; continue }
    if (skipping && line.trim().startsWith('[')) skipping = false
    if (!skipping && line.length > 0) out.push(line)
  }
  fs.writeFileSync(configPath, out.length ? out.join('\\n') + '\\n' : '', 'utf8')
}
`
      : `#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const args = process.argv.slice(2)
const home = process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME || process.env.USERPROFILE || ${JSON.stringify(homeDir)}, '.claude')
const regPath = path.join(home, 'plugins', 'installed_plugins.json')
fs.mkdirSync(path.dirname(regPath), { recursive: true })
const read = () => (fs.existsSync(regPath) ? JSON.parse(fs.readFileSync(regPath, 'utf8')) : { plugins: {} })
if (args[0] === 'plugin' && args[1] === 'install') {
  const id = args[2]
  const [name, market] = id.split('@')
  fs.mkdirSync(path.join(home, 'plugins', 'cache', market, name), { recursive: true })
  const doc = read()
  doc.plugins = doc.plugins || {}
  doc.plugins[id] = [{ scope: 'user' }]
  fs.writeFileSync(regPath, JSON.stringify(doc, null, 2) + '\\n', 'utf8')
} else if (args[0] === 'plugin' && args[1] === 'uninstall') {
  const id = args[2]
  const doc = read()
  if (doc.plugins) delete doc.plugins[id]
  fs.writeFileSync(regPath, JSON.stringify(doc, null, 2) + '\\n', 'utf8')
}
`
  writeFileSync(binPath, script, 'utf8')
  chmodSync(binPath, 0o755)
  if (process.platform === 'win32') {
    writeFileSync(`${binPath}.cmd`, `@node "%~dp0\\${cli}" %*\r\n`, 'utf8')
  }
  return binPath
}

describe('Agent 全局接入服务', () => {
  it('覆盖 Cursor、Antigravity、Pi 的安装、幂等重装、过期检测与移除', async () => {
    vi.stubEnv('PI_CODING_AGENT_DIR', undefined)
    const { homeDir, service } = createService()

    const initialList = await service.list()
    expect(initialList.map((item) => item.client)).toEqual([
      'codex',
      'claude',
      'cursor',
      'antigravity',
      'pi'
    ])

    // Cursor
    expect((await service.inspect('cursor')).status).toBe('missing')
    const cursorFirst = await service.setup('cursor')
    expect(cursorFirst).toMatchObject({
      action: 'setup',
      changed: true,
      status: { client: 'cursor', status: 'installed' }
    })
    expect((await service.setup('cursor')).changed).toBe(false)
    const cursorManifest = join(homeDir, '.cursor/plugins/local/loci/.cursor-plugin/plugin.json')
    writeFileSync(cursorManifest, JSON.stringify({ name: 'loci', version: '0.0.1' }), 'utf8')
    expect((await service.inspect('cursor')).status).toBe('outdated')
    expect(await service.setup('cursor')).toMatchObject({
      changed: true,
      status: { status: 'installed' }
    })
    expect(await service.remove('cursor')).toMatchObject({
      action: 'remove',
      changed: true,
      status: { status: 'missing' }
    })
    expect((await service.remove('cursor')).changed).toBe(false)

    // Antigravity
    expect((await service.inspect('antigravity')).status).toBe('missing')
    expect(await service.setup('antigravity')).toMatchObject({
      changed: true,
      status: { client: 'antigravity', status: 'installed' }
    })
    expect((await service.setup('antigravity')).changed).toBe(false)
    expect(await service.remove('antigravity')).toMatchObject({
      changed: true,
      status: { status: 'missing' }
    })

    // Pi（含全局规则区块过期检测与个人规则保留）
    const piAgents = join(homeDir, '.pi/agent/AGENTS.md')
    mkdirSync(join(homeDir, '.pi/agent'), { recursive: true })
    writeFileSync(piAgents, '# My Pi Rules\n', 'utf8')
    expect(await service.setup('pi')).toMatchObject({
      changed: true,
      status: { client: 'pi', status: 'installed' }
    })
    expect(readFileSync(piAgents, 'utf8')).toContain('<!-- agentweave:loci:start -->')
    expect((await service.setup('pi')).changed).toBe(false)

    writeFileSync(
      piAgents,
      '# My Pi Rules\n<!-- agentweave:loci:start -->\noutdated body\n<!-- agentweave:loci:end -->\n',
      'utf8'
    )
    expect((await service.inspect('pi')).status).toBe('outdated')
    expect(await service.setup('pi')).toMatchObject({
      changed: true,
      status: { status: 'installed' }
    })
    expect(await service.remove('pi')).toMatchObject({
      changed: true,
      status: { status: 'missing' }
    })
    expect(readFileSync(piAgents, 'utf8').trim()).toBe('# My Pi Rules')
  })

  it('Pi 使用自定义目录时按同一路径检查安装状态和规则', async () => {
    const { root, homeDir, service } = createService()
    const piRoot = join(root, 'custom-pi')
    vi.stubEnv('HOME', homeDir)
    vi.stubEnv('USERPROFILE', homeDir)
    vi.stubEnv('PI_CODING_AGENT_DIR', piRoot)

    expect((await service.setup('pi')).status.status).toBe('installed')
    expect(existsSync(join(piRoot, 'agentweave-packages', 'loci'))).toBe(true)
    expect((await service.setup('pi')).changed).toBe(false)
    writeFileSync(join(piRoot, 'AGENTS.md'), '# changed', 'utf8')
    expect((await service.inspect('pi')).status).toBe('outdated')
    expect((await service.remove('pi')).changed).toBe(true)
  })

  it('Codex 与 Claude 在缺少 CLI 时报告 unavailable，提供 CLI 后支持接入与过期检测，并拒绝 claude-code 别名', async () => {
    const { homeDir, service } = createService()
    mkdirSync(join(homeDir, '.codex'), { recursive: true })
    mkdirSync(join(homeDir, '.claude'), { recursive: true })

    expect(await service.inspect('codex')).toMatchObject({
      client: 'codex',
      detected: false,
      cliAvailable: false,
      status: 'unavailable'
    })
    expect(await service.inspect('claude')).toMatchObject({
      client: 'claude',
      detected: false,
      cliAvailable: false,
      status: 'unavailable'
    })
    await expect(service.inspect('claude-code')).rejects.toThrow('不支持的 Agent 客户端')
    await expect(service.inspect('vscode')).rejects.toThrow('不支持的 Agent 客户端')

    // 缺少 CLI 时 setup 必须在写盘前失败
    const legacyCodex = join(homeDir, '.codex/AGENTS.md')
    await expect(service.setup('codex')).rejects.toThrow('命令行程序')

    // 提供可执行假 CLI 后完整走通 codex 与 claude
    installFakeNativeCli(homeDir, 'codex')
    installFakeNativeCli(homeDir, 'claude')
    expect(await service.inspect('codex')).toMatchObject({
      detected: true,
      cliAvailable: true,
      status: 'missing'
    })

    const codexSetup = await service.setup('codex')
    expect(codexSetup).toMatchObject({
      changed: true,
      status: { client: 'codex', status: 'installed', cliAvailable: true }
    })
    expect((await service.setup('codex')).changed).toBe(false)

    // 修改受管规则区块后检测为 outdated
    writeFileSync(
      legacyCodex,
      '<!-- agentweave:loci:start -->\nstale\n<!-- agentweave:loci:end -->\n'
    )
    expect((await service.inspect('codex')).status).toBe('outdated')
    expect(await service.setup('codex')).toMatchObject({
      changed: true,
      status: { status: 'installed' }
    })
    expect(await service.remove('codex')).toMatchObject({
      changed: true,
      status: { status: 'missing' }
    })

    const claudeSetup = await service.setup('claude')
    expect(claudeSetup).toMatchObject({
      changed: true,
      status: { client: 'claude', status: 'installed', cliAvailable: true }
    })
    expect(await service.remove('claude')).toMatchObject({
      changed: true,
      status: { client: 'claude', status: 'missing' }
    })
    expect(() => service.setup('claude-code')).toThrow('不支持的 Agent 客户端')
  })

  it('同客户端单飞复用、接入与移除串行收敛，并遵守跨进程文件锁等待与超时', async () => {
    const { dataDir, service } = createService()

    const first = service.setup('antigravity')
    const duplicate = service.setup('antigravity')
    expect(first).toBe(duplicate)
    await first

    const setupAgain = service.setup('antigravity')
    const remove = service.remove('antigravity')
    await Promise.all([setupAgain, remove])
    expect((await service.inspect('antigravity')).status).toBe('missing')

    // 跨进程锁释放后继续完成
    vi.useFakeTimers()
    const lock = acquireRuntimeLock(dataDir, 'agent-integration-antigravity', '另一个 Loci 入口')
    const pending = service.setup('antigravity')
    await vi.advanceTimersByTimeAsync(5_100)
    lock.release()
    await vi.advanceTimersByTimeAsync(AGENT_INTEGRATION_LOCK_RETRY_INTERVAL_MS)
    vi.useRealTimers()
    await expect(pending).resolves.toMatchObject({ status: { status: 'installed' } })

    // 真正超时抛出 RuntimeLockedError，锁释放后可重试
    vi.useFakeTimers()
    const held = acquireRuntimeLock(dataDir, 'agent-integration-antigravity', '另一个 Loci 入口')
    const timedOut = service.remove('antigravity')
    const rejected = expect(timedOut).rejects.toMatchObject({
      name: 'RuntimeLockedError',
      message: expect.stringContaining('请稍后重试')
    })
    await vi.advanceTimersByTimeAsync(
      AGENT_INTEGRATION_LOCK_WAIT_TIMEOUT_MS + AGENT_INTEGRATION_LOCK_RETRY_INTERVAL_MS
    )
    await rejected
    held.release()
    vi.useRealTimers()
    await expect(service.remove('antigravity')).resolves.toMatchObject({
      status: { status: 'missing' }
    })
  })
})
