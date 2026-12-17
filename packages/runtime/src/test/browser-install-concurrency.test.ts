import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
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
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  browserInstallationStatus,
  readBrowserReadyMarker,
  readExecutableStat
} from '../browser-crawler.js'
import { BrowserManager } from '../browser-manager.js'

const roots: string[] = []
const children: Array<{ process: ChildProcess; exited: Promise<unknown> }> = []

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.process.exitCode === null && child.process.signalCode === null) {
      child.process.kill('SIGKILL')
    }
    await child.exited.catch(() => undefined)
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'loci-browser-concurrency-'))
  roots.push(root)
  return root
}

function createFakeExecutable(path: string, content = '#!/bin/sh\nexit 0\n'): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
  chmodSync(path, 0o755)
}

/** 为 --experimental-transform-types 子进程注册 .js -> .ts 解析钩子，直接加载源码模块。 */
function tsResolvePreamble(): string {
  const hookSource = `
    import { existsSync } from 'node:fs'
    import { fileURLToPath } from 'node:url'
    export async function resolve(specifier, context, nextResolve) {
      try {
        return await nextResolve(specifier, context)
      } catch (error) {
        if (specifier.endsWith('.js') && context.parentURL?.startsWith('file:')) {
          const candidate = new URL(specifier.slice(0, -3) + '.ts', context.parentURL)
          if (existsSync(fileURLToPath(candidate))) {
            return { url: candidate.href, shortCircuit: true }
          }
        }
        throw error
      }
    }
  `
  const hookUrl = `data:text/javascript,${encodeURIComponent(hookSource)}`
  return `
    import { register } from 'node:module'
    register(${JSON.stringify(hookUrl)})
  `
}

interface ChildInstallConfig {
  cacheDir: string
  browsersPath: string
  executable: string
  playwrightVersion: string
  installLog: string
  binaryWrittenSignal?: string
  proceedSignal?: string
  crashAfterBinaryWrite?: boolean
  installDelayMs?: number
}

function spawnInstallerChild(config: ChildInstallConfig) {
  const managerUrl = pathToFileURL(resolve('src/browser-manager.ts')).href
  const crawlerUrl = pathToFileURL(resolve('src/browser-crawler.ts')).href
  const script = `
    ${tsResolvePreamble()}
    import { appendFileSync, chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
    import { dirname } from 'node:path'
    import { setTimeout as delay } from 'node:timers/promises'
    const { BrowserManager } = await import(${JSON.stringify(managerUrl)})
    const { browserInstallationStatus, readExecutableStat } = await import(${JSON.stringify(crawlerUrl)})
    const cfg = ${JSON.stringify(config)}

    const manager = new BrowserManager({
      browsersPath: cfg.browsersPath,
      lockRoot: cfg.cacheDir,
      owner: '子进程-' + process.pid,
      pollIntervalMs: 30,
      runCommand: async () => {
        appendFileSync(cfg.installLog, process.pid + '\\n')
        mkdirSync(dirname(cfg.executable), { recursive: true })
        writeFileSync(cfg.executable, '#!/bin/sh\\n# pid=' + process.pid + '\\nexit 0\\n')
        chmodSync(cfg.executable, 0o755)
        if (cfg.binaryWrittenSignal) writeFileSync(cfg.binaryWrittenSignal, String(process.pid))
        process.send?.({ type: 'installing', pid: process.pid })
        if (cfg.crashAfterBinaryWrite) process.kill(process.pid, 'SIGKILL')
        if (cfg.proceedSignal) {
          while (!existsSync(cfg.proceedSignal)) await delay(20)
        } else if (cfg.installDelayMs) {
          await delay(cfg.installDelayMs)
        }
      },
      verify: async () => {
        const ready = readExecutableStat(cfg.executable) !== null
        return {
          installed: ready,
          executable: cfg.executable,
          launchable: ready,
          chromiumVersion: ready ? '133.0' : null,
          playwrightVersion: cfg.playwrightVersion,
          error: ready ? null : 'executable missing'
        }
      }
    })

    process.send?.({ type: 'ready', pid: process.pid })
    await new Promise((resolveGo) => {
      process.once('message', (msg) => {
        if (msg === 'go') resolveGo()
      })
    })
    try {
      const status = await manager.ensureInstalled()
      const installed = browserInstallationStatus(cfg.browsersPath).installed
      process.send?.({ type: 'done', ok: true, pid: process.pid, installed, statusInstalled: status.installed })
      process.exit(0)
    } catch (error) {
      process.send?.({ type: 'done', ok: false, pid: process.pid, error: String(error) })
      process.exit(1)
    }
  `
  const child = spawn(
    process.execPath,
    ['--experimental-transform-types', '--input-type=module', '--eval', script],
    { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] }
  )
  const exited = once(child, 'exit')
  let stderr = ''
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8')
  })
  children.push({ process: child, exited })
  const waitMessage = <T extends Record<string, unknown>>(type: string): Promise<T> =>
    new Promise((resolveMessage, rejectMessage) => {
      const onMessage = (message: unknown) => {
        if (
          message &&
          typeof message === 'object' &&
          (message as { type?: string }).type === type
        ) {
          child.off('message', onMessage)
          child.off('exit', onExit)
          resolveMessage(message as T)
        }
      }
      const onExit = (code: number | null, signal: string | null) => {
        child.off('message', onMessage)
        rejectMessage(new Error(`子进程提前退出 code=${code} signal=${signal} stderr=${stderr}`))
      }
      child.on('message', onMessage)
      child.once('exit', onExit)
    })
  return { process: child, exited, waitMessage }
}

describe('浏览器原子安装与跨进程并发单飞', () => {
  it('同进程并发 ensureInstalled 只执行一次安装并原子写入就绪标记', async () => {
    const root = temporaryRoot()
    const browsersPath = join(root, 'playwright')
    const { executable, playwrightVersion } = browserInstallationStatus(browsersPath)
    let releaseInstall: (() => void) | undefined
    const runCommand = vi.fn(async () => {
      createFakeExecutable(executable)
      // 尚未通过启动验证与原子落盘就绪标记前，外部观察必须仍为未就绪。
      expect(browserInstallationStatus(browsersPath).installed).toBe(false)
      await new Promise<void>((resolveInstall) => {
        releaseInstall = resolveInstall
      })
    })
    const verify = vi.fn(async () => ({
      installed: true,
      executable,
      launchable: true,
      chromiumVersion: '133.0',
      playwrightVersion,
      error: null
    }))
    const manager = new BrowserManager({
      browsersPath,
      lockRoot: root,
      owner: '同进程测试',
      runCommand,
      verify
    })

    const callers = Array.from({ length: 5 }, () => manager.ensureInstalled())
    await vi.waitFor(() => expect(releaseInstall).toBeTypeOf('function'))
    expect(runCommand).toHaveBeenCalledTimes(1)
    expect(manager.isInstalled()).toBe(false)

    releaseInstall?.()
    const results = await Promise.all(callers)

    expect(runCommand).toHaveBeenCalledTimes(1)
    expect(verify).toHaveBeenCalledTimes(1)
    expect(results.every((item) => item.installed && item.launchable)).toBe(true)
    expect(manager.isInstalled()).toBe(true)
    expect(readBrowserReadyMarker(browsersPath)).toMatchObject({
      executable,
      playwrightVersion
    })

    // 已就绪后再次调用直接返回，不重复触发安装命令。
    await manager.ensureInstalled()
    expect(runCommand).toHaveBeenCalledTimes(1)
  })

  it('跨进程并发 ensureInstalled 只安装一次，且在就绪标记写入前阻止提前读取半成品', async () => {
    const root = temporaryRoot()
    const browsersPath = join(root, 'playwright')
    const { executable, playwrightVersion } = browserInstallationStatus(browsersPath)
    const installLog = join(root, 'install.log')
    const binaryWrittenSignal = join(root, 'binary-written')
    const proceedSignal = join(root, 'proceed')

    const workers = Array.from({ length: 4 }, () =>
      spawnInstallerChild({
        cacheDir: root,
        browsersPath,
        executable,
        playwrightVersion,
        installLog,
        binaryWrittenSignal,
        proceedSignal
      })
    )
    await Promise.all(workers.map((worker) => worker.waitMessage('ready')))

    const donePromises = workers.map((worker) =>
      worker.waitMessage<{ ok: boolean; installed: boolean; statusInstalled: boolean }>('done')
    )
    for (const worker of workers) worker.process.send('go')

    // 等待胜出进程写出可执行文件，验证此时就绪标记尚未落盘，不能被误判为已安装。
    await vi.waitFor(() => expect(existsSync(binaryWrittenSignal)).toBe(true), { timeout: 10_000 })
    expect(readExecutableStat(executable)).not.toBeNull()
    expect(browserInstallationStatus(browsersPath).installed).toBe(false)
    expect(readBrowserReadyMarker(browsersPath)).toBeNull()

    // 放行胜出进程完成启动校验和原子写入就绪标记，所有等待进程一起成功。
    writeFileSync(proceedSignal, 'ok')
    const results = await Promise.all(donePromises)
    await Promise.all(workers.map((worker) => worker.exited))

    expect(results).toHaveLength(4)
    expect(results.every((item) => item.ok && item.installed && item.statusInstalled)).toBe(true)
    const invocations = readFileSync(installLog, 'utf8').trim().split('\n').filter(Boolean)
    expect(invocations).toHaveLength(1)
    const stat = readExecutableStat(executable)
    expect(readBrowserReadyMarker(browsersPath)).toMatchObject({
      executable,
      size: stat?.size,
      mtimeMs: stat?.mtimeMs,
      playwrightVersion
    })
  }, 20_000)

  it('等待其他进程安装锁期间可通过 AbortSignal 立即取消，且不破坏持锁安装方', async () => {
    const root = temporaryRoot()
    const browsersPath = join(root, 'playwright')
    const { executable, playwrightVersion } = browserInstallationStatus(browsersPath)
    const installLog = join(root, 'install.log')
    const binaryWrittenSignal = join(root, 'binary-written')
    const proceedSignal = join(root, 'proceed')

    const installer = spawnInstallerChild({
      cacheDir: root,
      browsersPath,
      executable,
      playwrightVersion,
      installLog,
      binaryWrittenSignal,
      proceedSignal
    })
    await installer.waitMessage('ready')
    const installerDone = installer.waitMessage<{ ok: boolean; installed: boolean }>('done')
    installer.process.send('go')
    await vi.waitFor(() => expect(existsSync(binaryWrittenSignal)).toBe(true), { timeout: 10_000 })

    const waiter = new BrowserManager({
      browsersPath,
      lockRoot: root,
      owner: '等待方',
      pollIntervalMs: 150,
      runCommand: vi.fn(async () => {
        throw new Error('等待方被取消后不应接管安装')
      })
    })
    const controller = new AbortController()
    const cancellation = new Error('用户取消等待')
    const waiting = waiter.ensureInstalled(controller.signal)

    await new Promise((resolvePause) => setTimeout(resolvePause, 40))
    const startedAbort = Date.now()
    controller.abort(cancellation)
    await expect(waiting).rejects.toBe(cancellation)
    expect(Date.now() - startedAbort).toBeLessThan(120)

    // 放行持锁安装进程，确认安装方未受任何影响并正常完成原子落盘。
    writeFileSync(proceedSignal, 'ok')
    expect(await installerDone).toMatchObject({ ok: true, installed: true })
    await installer.exited
    expect(browserInstallationStatus(browsersPath).installed).toBe(true)
    expect(readFileSync(installLog, 'utf8').trim().split('\n').filter(Boolean)).toHaveLength(1)
  }, 20_000)

  it('持锁安装进程异常崩溃后，等待进程能回收锁并覆盖半成品完成安装', async () => {
    const root = temporaryRoot()
    const browsersPath = join(root, 'playwright')
    const { executable, playwrightVersion } = browserInstallationStatus(browsersPath)
    const installLog = join(root, 'install.log')
    const binaryWrittenSignal = join(root, 'binary-written')

    const crasher = spawnInstallerChild({
      cacheDir: root,
      browsersPath,
      executable,
      playwrightVersion,
      installLog,
      binaryWrittenSignal,
      crashAfterBinaryWrite: true
    })
    await crasher.waitMessage('ready')
    crasher.process.send('go')
    await crasher.exited

    // 崩溃后磁盘上有残留可执行文件但没有就绪标记，必须重新安装而非误判就绪。
    expect(readExecutableStat(executable)).not.toBeNull()
    expect(browserInstallationStatus(browsersPath).installed).toBe(false)

    const survivor = spawnInstallerChild({
      cacheDir: root,
      browsersPath,
      executable,
      playwrightVersion,
      installLog
    })
    await survivor.waitMessage('ready')
    const survivorDone = survivor.waitMessage<{ ok: boolean; installed: boolean }>('done')
    survivor.process.send('go')

    expect(await survivorDone).toMatchObject({ ok: true, installed: true })
    await survivor.exited
    expect(browserInstallationStatus(browsersPath).installed).toBe(true)
    expect(readFileSync(installLog, 'utf8').trim().split('\n').filter(Boolean)).toHaveLength(2)
  }, 20_000)
})
