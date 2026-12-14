import { createHash } from 'node:crypto'
import { normalizeUrl } from '@loci/core'
import type { CrawlProgress, LibraryCrawlStatus } from '@loci/shared'
import { RuntimeLockedError } from './runtime-lock.js'

type ProgressListener = (progress: CrawlProgress) => void

interface ActiveCrawlTask {
  promise: Promise<unknown>
  controller: AbortController
  unabortableCount: number
  abortableTokens: Set<symbol>
  listeners: Set<ProgressListener>
  latest: CrawlProgress | undefined
  requestKey?: string
}

/** 保留无效输入供抓取层报告，并让同一组有效页面在不同入口生成同一个键。 */
export function crawlRequestKey(
  kind: LibraryCrawlStatus['kind'],
  urls: readonly string[] = []
): string {
  const normalized = urls.map((url) => {
    try {
      return normalizeUrl(url)
    } catch {
      return url
    }
  })
  return createHash('sha256')
    .update(JSON.stringify([kind, [...new Set(normalized)].sort()]))
    .digest('hex')
}

/**
 * 同一进程内按文档源复用整库或指定页面抓取任务；
 * 采用引用计数管理订阅者取消信号，单个调用方取消不会中断仍在等待的其他订阅者。
 */
export class CrawlTaskCoordinator {
  readonly #tasks = new Map<string, ActiveCrawlTask>()

  run<T = CrawlProgress>(
    sourceId: string,
    start: (onProgress: ProgressListener, signal: AbortSignal) => Promise<T>,
    onProgress?: ProgressListener,
    signal?: AbortSignal,
    requestKey?: string
  ): Promise<T> {
    if (signal?.aborted) return Promise.reject(toAbortError(signal))
    const active = this.#tasks.get(sourceId)
    if (active) {
      if (active.requestKey !== requestKey) {
        return Promise.reject(new RuntimeLockedError('文档库已有其他抓取正在运行', null))
      }
      return this.#subscribe<T>(active, onProgress, signal)
    }

    const controller = new AbortController()
    const listeners = new Set<ProgressListener>()
    const task: ActiveCrawlTask = {
      controller,
      unabortableCount: 0,
      abortableTokens: new Set<symbol>(),
      listeners,
      requestKey,
      latest: undefined,
      promise: Promise.resolve().then(() =>
        start((progress) => {
          task.latest = progress
          for (const listener of task.listeners) notify(listener, progress)
        }, controller.signal)
      )
    }
    this.#tasks.set(sourceId, task)
    const cleanup = (): void => {
      if (this.#tasks.get(sourceId) === task) this.#tasks.delete(sourceId)
    }
    void task.promise.then(cleanup, cleanup)
    return this.#subscribe<T>(task, onProgress, signal)
  }

  #subscribe<T>(
    task: ActiveCrawlTask,
    onProgress?: ProgressListener,
    signal?: AbortSignal
  ): Promise<T> {
    if (onProgress) {
      task.listeners.add(onProgress)
      if (task.latest) notify(onProgress, task.latest)
    }
    if (!signal) {
      task.unabortableCount += 1
      return task.promise as Promise<T>
    }

    const token = Symbol('crawl-subscriber')
    task.abortableTokens.add(token)

    return new Promise<T>((resolve, reject) => {
      let settled = false
      const detach = (): void => {
        signal.removeEventListener('abort', cancel)
        task.abortableTokens.delete(token)
        if (onProgress) task.listeners.delete(onProgress)
      }
      const cancel = (): void => {
        if (settled) return
        settled = true
        const error = toAbortError(signal)
        detach()
        if (task.unabortableCount === 0 && task.abortableTokens.size === 0) {
          task.controller.abort(error)
          // 最后一个订阅者取消时等待底层任务完成取消落盘与锁释放，防止运行时提前关闭数据库。
          void task.promise.then(
            () => reject(error),
            () => reject(error)
          )
          return
        }
        reject(error)
      }
      signal.addEventListener('abort', cancel, { once: true })
      if (signal.aborted) {
        cancel()
        return
      }
      void (task.promise as Promise<T>).then(
        (value) => {
          if (settled) return
          settled = true
          detach()
          resolve(value)
        },
        (error) => {
          if (settled) return
          settled = true
          detach()
          reject(error)
        }
      )
    })
  }

  isRunning(sourceId: string): boolean {
    return this.#tasks.has(sourceId)
  }
}

function toAbortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason
  return new Error(typeof signal.reason === 'string' ? signal.reason : '操作已取消')
}

function notify(listener: ProgressListener, progress: CrawlProgress): void {
  try {
    listener(progress)
  } catch (error) {
    console.error('抓取进度回调失败', error)
  }
}
