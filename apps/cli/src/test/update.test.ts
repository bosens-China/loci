import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runCli } from '../cli.js'
import { CliCanceledError } from '../errors.js'
import { confirmWrite, isNonInteractiveTerminal, selectClient } from '../ui.js'
import {
  CLI_VERSION,
  DEFAULT_UPGRADE_COMMAND,
  readCachedUpdate,
  shouldNotifyUpdate,
  startDailyUpdateCheck
} from '../update.js'

const cleanups: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  cleanups.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

describe('CLI update notification gating & upgrade contract', () => {
  it('交互式终端下裸敲 loci 与常规命令都会触发更新检查和提示', () => {
    expect(shouldNotifyUpdate([], { isTTY: true, env: {} })).toBe(true)
    expect(shouldNotifyUpdate(['list'], { isTTY: true, env: {} })).toBe(true)
    expect(shouldNotifyUpdate(['--help'], { isTTY: true, env: {} })).toBe(true)
  })

  it('在非 TTY、--json、upgrade、版本查询或禁用环境变量下跳过', () => {
    expect(shouldNotifyUpdate([], { isTTY: false, env: {} })).toBe(false)
    expect(shouldNotifyUpdate(['list', '--json'], { isTTY: true, env: {} })).toBe(false)
    expect(shouldNotifyUpdate(['upgrade'], { isTTY: true, env: {} })).toBe(false)
    expect(shouldNotifyUpdate(['--version'], { isTTY: true, env: {} })).toBe(false)
    expect(shouldNotifyUpdate(['-V'], { isTTY: true, env: {} })).toBe(false)
    expect(shouldNotifyUpdate(['__crawl'], { isTTY: true, env: {} })).toBe(false)
    expect(shouldNotifyUpdate(['list'], { isTTY: true, env: { CI: 'true' } })).toBe(false)
    expect(shouldNotifyUpdate(['list'], { isTTY: true, env: { LOCI_NO_UPDATE_CHECK: '1' } })).toBe(
      false
    )
  })

  it('loci upgrade --json 输出 upgradeCommand 与版本对比信息', async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), 'loci-upgrade-test-'))
    cleanups.push(cacheDir)
    vi.stubEnv('LOCI_CACHE_DIR', cacheDir)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ version: '99.0.0' }), { status: 200 }))
    )
    let stdout = ''
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      stdout += String(chunk)
      return true
    })

    await runCli(['upgrade', '--json'])

    expect(JSON.parse(stdout)).toEqual({
      currentVersion: CLI_VERSION,
      latestVersion: '99.0.0',
      updateAvailable: true,
      upgradeCommand: DEFAULT_UPGRADE_COMMAND
    })
  })

  it('startDailyUpdateCheck 通过 import.meta.url 解析 CLI 入口并写入更新缓存', async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), 'loci-daily-update-'))
    cleanups.push(cacheDir)
    const preload = join(cacheDir, 'mock-fetch.mjs')
    writeFileSync(
      preload,
      'globalThis.fetch = async () => new Response(JSON.stringify({ version: "99.1.0" }), { status: 200 });\n',
      'utf8'
    )
    const existingNodeOptions = process.env.NODE_OPTIONS ? `${process.env.NODE_OPTIONS} ` : ''
    vi.stubEnv('NODE_OPTIONS', `${existingNodeOptions}--import=${pathToFileURL(preload).href}`)
    vi.stubEnv('CI', '')
    vi.stubEnv('LOCI_NO_UPDATE_CHECK', '')
    vi.stubEnv('NO_UPDATE_NOTIFIER', '')

    const originalArgv1 = process.argv[1]
    process.argv[1] = join(cacheDir, 'missing-argv1.js')
    try {
      startDailyUpdateCheck(['list'], { isTTY: true, env: {}, cacheDir })
    } finally {
      process.argv[1] = originalArgv1
    }

    const deadline = Date.now() + 8000
    let cached = readCachedUpdate({ cacheDir })
    while (!cached && Date.now() < deadline) {
      await delay(50)
      cached = readCachedUpdate({ cacheDir })
    }
    expect(cached).toEqual({
      currentVersion: CLI_VERSION,
      latestVersion: '99.1.0'
    })
  }, 15000)

  it('TTY 下传入 --json 或 CI 时仍视为非交互终端，取消退出码为非零', async () => {
    expect(new CliCanceledError().exitCode).toBe(130)

    const stdinDescriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
    const stderrDescriptor = Object.getOwnPropertyDescriptor(process.stderr, 'isTTY')
    const originalArgv = [...process.argv]
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true })
    Object.defineProperty(process.stderr, 'isTTY', { value: true, configurable: true })
    try {
      vi.stubEnv('CI', '')
      process.argv = ['node', 'loci', 'category', 'delete', 'foo', '--json']
      expect(isNonInteractiveTerminal()).toBe(true)
      await expect(confirmWrite('确认？')).rejects.toThrow('--yes')
      await expect(selectClient([{ value: 'codex', label: 'Codex' }])).rejects.toThrow(
        '请指定 Agent 客户端'
      )

      process.argv = ['node', 'loci', 'category', 'delete', 'foo']
      vi.stubEnv('CI', '1')
      expect(isNonInteractiveTerminal()).toBe(true)

      vi.stubEnv('CI', '')
      Object.defineProperty(process.stderr, 'isTTY', { value: false, configurable: true })
      expect(isNonInteractiveTerminal()).toBe(true)
    } finally {
      process.argv = originalArgv
      if (stdinDescriptor) Object.defineProperty(process.stdin, 'isTTY', stdinDescriptor)
      else Reflect.deleteProperty(process.stdin, 'isTTY')
      if (stderrDescriptor) Object.defineProperty(process.stderr, 'isTTY', stderrDescriptor)
      else Reflect.deleteProperty(process.stderr, 'isTTY')
    }

    const entry = fileURLToPath(new URL('../index.ts', import.meta.url))
    const isolatedRoot = mkdtempSync(join(tmpdir(), 'loci-setup-json-'))
    cleanups.push(isolatedRoot)
    const exit = await new Promise<{ code: number | null; stdout: string }>((resolve) => {
      const child = spawn(process.execPath, ['--import', 'tsx', entry, 'setup', '--json'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          LOCI_DATA_DIR: join(isolatedRoot, 'data'),
          LOCI_CACHE_DIR: join(isolatedRoot, 'cache'),
          HOME: join(isolatedRoot, 'home'),
          USERPROFILE: join(isolatedRoot, 'home'),
          CODEX_HOME: join(isolatedRoot, 'home', '.codex')
        }
      })
      let stdout = ''
      child.stdout.on('data', (chunk) => {
        stdout += String(chunk)
      })
      child.on('close', (code) => resolve({ code, stdout }))
    })
    expect(exit.code).toBe(2)
    expect(JSON.parse(exit.stdout)).toEqual({
      error: '请指定 Agent 客户端（codex、claude、cursor、antigravity、pi），或使用 --all'
    })
  })
})
