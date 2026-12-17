import { setTimeout as delay } from 'node:timers/promises'
import type { BrowserOperationStatus, LocalBrowserStatus } from '@loci/shared'
import type { RuntimeLock } from './runtime-lock.js'

export interface BrowserVerification {
  installed: boolean
  executable: string
  launchable: boolean
  chromiumVersion: string | null
  playwrightVersion: string
  error: string | null
}

/** 合并主锁与附属锁，释放时按逆序释放，避免遗留陈旧锁文件。 */
export function combineLocks(
  primary: RuntimeLock,
  secondary: RuntimeLock | undefined
): RuntimeLock {
  return {
    path: primary.path,
    release: () => {
      secondary?.release()
      primary.release()
    }
  }
}

export function verifiedStatus(
  checked: BrowserVerification,
  operation: BrowserOperationStatus | null
): LocalBrowserStatus {
  return {
    installed: checked.installed,
    launchable: checked.launchable,
    executablePath: checked.executable,
    chromiumVersion: checked.chromiumVersion,
    playwrightVersion: checked.playwrightVersion,
    checkedAt: new Date().toISOString(),
    error: checked.error,
    operation: cloneOperation(operation)
  }
}

export function cloneOperation(
  operation: BrowserOperationStatus | null
): BrowserOperationStatus | null {
  return operation ? { ...operation } : null
}

/** 支持 AbortSignal 立即中断等待，并将 signal.reason 原样抛给调用方。 */
export async function waitForDelay(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  try {
    await delay(ms, undefined, signal ? { signal } : undefined)
  } catch (error) {
    if (signal?.aborted) signal.throwIfAborted()
    throw error
  }
}

/** 在不中断共享任务的前提下，允许单个等待方通过 AbortSignal 立即退出等待。 */
export function awaitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}
