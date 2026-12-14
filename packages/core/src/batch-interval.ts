import { setTimeout as wait } from 'node:timers/promises'
import { randomIntervalSeconds } from '@loci/shared'
import { abortableSleep } from './abort.js'

export interface BatchIntervalOptions {
  batchSize: number
  minSeconds: number
  maxSeconds: number
  signal?: AbortSignal
  sleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>
  random?: () => number
}

/**
 * 按并发宽度划分抓取批次：首批次立即放行，之后每满一个批次统一休眠随机间隔，
 * 同一批次内的并发任务共享同一次栅栏等待，取消信号可立即中断休眠。
 */
export function createBatchIntervalController(
  options: BatchIntervalOptions
): (() => Promise<void>) | undefined {
  const minSeconds = Math.max(0, options.minSeconds)
  const maxSeconds = Math.max(0, options.maxSeconds)
  if (minSeconds === 0 && maxSeconds === 0) return undefined

  const batchSize = Math.max(1, options.batchSize)
  const sleep = options.sleep ?? ((ms, signal) => wait(ms, undefined, { signal }))
  let dispatched = 0
  let activeGate = Promise.resolve()

  return async () => {
    await activeGate
    const currentIndex = dispatched
    dispatched += 1
    if (currentIndex > 0 && currentIndex % batchSize === 0) {
      const pauseMs = randomIntervalSeconds(minSeconds, maxSeconds, options.random)
      if (pauseMs > 0) {
        // 历史字段名虽保留 Seconds 后缀，但实际配置边界 100~3000 语义为毫秒。
        const pause = abortableSleep(pauseMs, options.signal, sleep)
        activeGate = pause
        await pause
      }
    }
  }
}
