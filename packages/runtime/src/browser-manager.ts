import { randomUUID } from 'node:crypto'
import type {
  BrowserOperationKind,
  BrowserOperationPhase,
  BrowserOperationStatus,
  LocalBrowserStatus
} from '@loci/shared'
import {
  browserInstallationStatus,
  browserStatus,
  runBrowserCommand,
  type BrowserCommandProgress
} from './browser-crawler.js'
import {
  awaitWithSignal,
  cloneOperation,
  combineLocks,
  verifiedStatus,
  waitForDelay,
  type BrowserVerification
} from './browser-operation-utils.js'
import {
  readBrowserReadyMarker,
  readExecutableSignature,
  readExecutableStat,
  removeBrowserReadyMarker,
  writeBrowserReadyMarker
} from './browser-ready-marker.js'
import { acquireRuntimeLock, RuntimeLockedError, type RuntimeLock } from './runtime-lock.js'

const DEFAULT_LOCK_POLL_INTERVAL_MS = 150

export interface BrowserManagerOptions {
  browsersPath: string
  lockRoot: string
  usageLockRoot?: string
  owner: string
  pollIntervalMs?: number
  beforeUninstall?: () => Promise<void>
  assertCanUninstall?: () => void
  onChange?: (status: BrowserOperationStatus) => void
  runCommand?: typeof runBrowserCommand
  verify?: (browsersPath: string) => Promise<BrowserVerification>
  isReady?: (browsersPath: string) => boolean
}

interface ActiveOperation {
  id: string
  kind: BrowserOperationKind
  promise: Promise<void>
  controller: AbortController
  cancellableWhenNoWaiters: boolean
  waiters: number
}

/** CLI 与本机 Web 共享的浏览器管理状态机；文件锁与原子就绪标记保障跨进程单飞安装。 */
export class BrowserManager {
  private operation: BrowserOperationStatus | null = null
  private active: ActiveOperation | null = null
  private verified: LocalBrowserStatus | null = null
  private verifiedSignature: string | null = null
  private verifying: Promise<LocalBrowserStatus> | null = null
  private readonly listeners = new Set<(operation: BrowserOperationStatus) => void>()
  private readonly runCommand: typeof runBrowserCommand
  private readonly verify: (browsersPath: string) => Promise<BrowserVerification>
  private readonly verifyUnmarked: (browsersPath: string) => Promise<BrowserVerification>
  private readonly isReady: (browsersPath: string) => boolean
  private readonly pollIntervalMs: number
  private readonly hasCustomVerify: boolean

  constructor(private readonly options: BrowserManagerOptions) {
    this.runCommand = options.runCommand ?? runBrowserCommand
    this.verify = options.verify ?? browserStatus
    this.verifyUnmarked =
      options.verify ?? ((path) => browserStatus(path, { requireReadyMarker: false }))
    this.isReady = options.isReady ?? ((path) => browserInstallationStatus(path).installed)
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_LOCK_POLL_INTERVAL_MS
    this.hasCustomVerify = options.verify !== undefined
  }

  isInstalled(): boolean {
    return this.isReady(this.options.browsersPath)
  }

  async getStatus(): Promise<LocalBrowserStatus> {
    if (this.active) return this.activeStatus()
    // 可执行文件仍存在且路径、修改时间与就绪状态未变化时复用上次验证结果，避免冷启动浏览器。
    if (this.verified && this.verifiedSignature !== null) {
      const installation = this.hasCustomVerify
        ? null
        : browserInstallationStatus(this.options.browsersPath)
      const expectedPath = installation ? installation.executable : this.verified.executablePath
      const signature =
        expectedPath === this.verified.executablePath ? readExecutableSignature(expectedPath) : null
      const readyMatches = !installation || installation.installed === this.verified.installed
      if (signature !== null && signature === this.verifiedSignature && readyMatches) {
        return { ...this.verified, operation: cloneOperation(this.operation) }
      }
    }
    this.verifying ??= (async () => {
      try {
        const checked = await this.verify(this.options.browsersPath)
        this.verified = verifiedStatus(checked, this.operation)
        this.verifiedSignature = readExecutableSignature(checked.executable)
        return this.verified
      } finally {
        this.verifying = null
      }
    })()
    const current = await this.verifying
    return { ...current, operation: cloneOperation(this.operation) }
  }

  /** 按需确保无头浏览器已安装并验证通过：进程内共享 Promise，跨进程抢锁排队并双重检查。 */
  async ensureInstalled(signal?: AbortSignal): Promise<LocalBrowserStatus> {
    signal?.throwIfAborted()
    if (!this.active && this.isReady(this.options.browsersPath)) return this.readyStatus()
    while (true) {
      signal?.throwIfAborted()
      if (this.active) {
        if (this.active.kind === 'install' && !this.active.controller.signal.aborted) {
          await this.awaitActiveOperation(this.active, signal)
          if (this.isReady(this.options.browsersPath)) return this.readyStatus()
          continue
        }
        await awaitWithSignal(
          this.active.promise.catch(() => undefined),
          signal
        )
        continue
      }
      if (this.isReady(this.options.browsersPath)) return this.readyStatus()
      let lock: RuntimeLock
      try {
        lock = acquireRuntimeLock(
          this.options.lockRoot,
          'browser-management',
          `${this.options.owner}安装无头浏览器`
        )
      } catch (error) {
        if (error instanceof RuntimeLockedError && error.key === 'browser-management') {
          await waitForDelay(this.pollIntervalMs, signal)
          continue
        }
        throw error
      }
      // 拿到跨进程锁后再次确认就绪标记（double-checked locking），防止在竞争窗口中重复安装。
      if (this.isReady(this.options.browsersPath)) {
        lock.release()
        return this.readyStatus()
      }
      const active = this.launchWithLock('install', lock, true)
      await this.awaitActiveOperation(active, signal)
      return this.readyStatus()
    }
  }

  start(kind: BrowserOperationKind): BrowserOperationStatus {
    if (this.active) {
      if (this.operation?.kind === kind) return cloneOperation(this.operation)!
      throw new Error(
        `浏览器正在${this.operation?.kind === 'install' ? '安装' : '卸载'}，请等待完成后重试`
      )
    }
    const operationLock = acquireRuntimeLock(
      this.options.lockRoot,
      'browser-management',
      `${this.options.owner}${kind === 'install' ? '安装' : '卸载'}无头浏览器`
    )
    let usageLock: RuntimeLock | undefined
    try {
      if (kind === 'uninstall' && this.options.usageLockRoot) {
        usageLock = acquireRuntimeLock(
          this.options.usageLockRoot,
          'browser-uninstall',
          `${this.options.owner}卸载无头浏览器`
        )
      }
      if (kind === 'uninstall') this.options.assertCanUninstall?.()
    } catch (error) {
      usageLock?.release()
      operationLock.release()
      throw error
    }
    this.launchWithLock(kind, combineLocks(operationLock, usageLock), false)
    return cloneOperation(this.operation)!
  }

  async run(kind: BrowserOperationKind): Promise<LocalBrowserStatus> {
    if (kind === 'install') return this.ensureInstalled()
    const operation = this.start(kind)
    const active = this.active
    if (active?.id === operation.id) await active.promise
    return this.getStatus()
  }

  async waitForCurrent(): Promise<void> {
    await this.active?.promise
  }

  /** Web transport 订阅当前 Runtime 的浏览器操作进度，不影响 CLI 回调。 */
  subscribe(listener: (operation: BrowserOperationStatus) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private launchWithLock(
    kind: BrowserOperationKind,
    lock: RuntimeLock,
    cancellableWhenNoWaiters: boolean
  ): ActiveOperation {
    const operation: BrowserOperationStatus = {
      id: randomUUID(),
      kind,
      state: 'running',
      phase: kind === 'install' ? 'preparing' : 'removing',
      progress: kind === 'install' ? 0 : null,
      message: kind === 'install' ? '正在准备浏览器安装' : '正在准备卸载浏览器',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null
    }
    this.operation = operation
    this.notify()
    const controller = new AbortController()
    const promise = this.execute(operation, lock, controller.signal)
    const active: ActiveOperation = {
      id: operation.id,
      kind,
      promise,
      controller,
      cancellableWhenNoWaiters,
      waiters: 0
    }
    this.active = active
    void promise.catch(() => undefined)
    return active
  }

  private async awaitActiveOperation(active: ActiveOperation, signal?: AbortSignal): Promise<void> {
    active.waiters += 1
    try {
      await awaitWithSignal(active.promise, signal)
    } finally {
      active.waiters -= 1
      if (active.cancellableWhenNoWaiters && active.waiters === 0 && signal?.aborted) {
        active.controller.abort(signal.reason)
      }
    }
  }

  private async execute(
    operation: BrowserOperationStatus,
    lock: RuntimeLock,
    signal: AbortSignal
  ): Promise<void> {
    this.verifiedSignature = null
    try {
      if (operation.kind === 'install') await this.install(operation, signal)
      else await this.uninstall(operation)
      operation.state = 'succeeded'
      operation.progress = 100
      operation.message = operation.kind === 'install' ? '浏览器安装完成' : '浏览器卸载完成'
      operation.finishedAt = new Date().toISOString()
      this.notify()
    } catch (error) {
      const message = error instanceof Error ? error.message : '浏览器操作失败'
      operation.state = 'failed'
      operation.error = message
      operation.message = message
      operation.finishedAt = new Date().toISOString()
      this.notify()
      throw error
    } finally {
      lock.release()
      if (this.active?.id === operation.id) this.active = null
    }
  }

  private async install(operation: BrowserOperationStatus, signal: AbortSignal): Promise<void> {
    await this.runCommand(
      this.options.browsersPath,
      'install',
      (progress) => this.updateInstallProgress(operation, progress),
      signal
    )
    signal.throwIfAborted()
    this.update(operation, 'validating', 100, '正在验证浏览器能否启动')
    const checked = await this.verifyUnmarked(this.options.browsersPath)
    signal.throwIfAborted()
    if (!checked.launchable) throw new Error(checked.error ?? '浏览器安装后仍无法启动')
    if (!this.hasCustomVerify || readExecutableStat(checked.executable) !== null) {
      writeBrowserReadyMarker(
        this.options.browsersPath,
        checked.executable,
        checked.playwrightVersion
      )
    }
    this.verified = verifiedStatus(checked, operation)
    this.verifiedSignature = readExecutableSignature(checked.executable)
  }

  private async uninstall(operation: BrowserOperationStatus): Promise<void> {
    this.update(operation, 'removing', null, '正在停止浏览器并清理安装文件')
    await this.options.beforeUninstall?.()
    removeBrowserReadyMarker(this.options.browsersPath)
    await this.runCommand(this.options.browsersPath, 'uninstall')
    removeBrowserReadyMarker(this.options.browsersPath)
    const checked = await this.verifyUnmarked(this.options.browsersPath)
    if (checked.installed) throw new Error('浏览器卸载完成，但安装文件仍然存在')
    this.verified = verifiedStatus(checked, operation)
    this.verifiedSignature = readExecutableSignature(checked.executable)
  }

  private updateInstallProgress(
    operation: BrowserOperationStatus,
    progress: BrowserCommandProgress
  ): void {
    const phase: BrowserOperationPhase = progress.progress === 100 ? 'installing' : 'downloading'
    this.update(operation, phase, progress.progress, progress.message)
  }

  private update(
    operation: BrowserOperationStatus,
    phase: BrowserOperationPhase,
    progress: number | null,
    message: string
  ): void {
    operation.phase = phase
    if (progress !== null) operation.progress = progress
    if (message) operation.message = message
    this.notify()
  }

  private readyStatus(): LocalBrowserStatus {
    const installation = browserInstallationStatus(this.options.browsersPath)
    const signature = readExecutableSignature(installation.executable)
    if (this.verified && signature !== null && signature === this.verifiedSignature) {
      return { ...this.verified, operation: cloneOperation(this.operation) }
    }
    const marker = readBrowserReadyMarker(this.options.browsersPath)
    return {
      installed: true,
      launchable: true,
      executablePath: marker?.executable ?? installation.executable,
      chromiumVersion: this.verified?.chromiumVersion ?? null,
      playwrightVersion: marker?.playwrightVersion ?? installation.playwrightVersion,
      checkedAt: marker?.verifiedAt ?? new Date().toISOString(),
      error: null,
      operation: cloneOperation(this.operation)
    }
  }

  private activeStatus(): LocalBrowserStatus {
    const installation = browserInstallationStatus(this.options.browsersPath)
    return {
      installed: installation.installed,
      launchable: this.verified?.launchable ?? null,
      executablePath: installation.executable,
      chromiumVersion: this.verified?.chromiumVersion ?? null,
      playwrightVersion: installation.playwrightVersion,
      checkedAt: this.verified?.checkedAt ?? null,
      error: this.verified?.error ?? null,
      operation: cloneOperation(this.operation)
    }
  }

  private notify(): void {
    if (!this.operation) return
    const operation = cloneOperation(this.operation)!
    this.options.onChange?.(operation)
    for (const listener of this.listeners) listener(operation)
  }
}
