import { setTimeout as wait } from 'node:timers/promises'
import { abortableSleep, throwIfAborted } from './abort.js'
import { retryAfterMs, retryBackoffMs } from './retry.js'
import type { FetchOptions } from './types.js'

const MAX_THROTTLE_LEVEL = 4
const BASE_PACING_INTERVAL_MS = 400
const MAX_PACING_INTERVAL_MS = 4_000
const REPEATED_503_THRESHOLD = 2
const RECOVERY_SUCCESS_THRESHOLD = 5

export interface AdaptiveCrawlThrottleOptions {
  signal?: AbortSignal
  sleep?: FetchOptions['sleep']
  now?: () => number
  random?: () => number
}

export interface AdaptiveCrawlThrottle {
  beforeRequest: () => Promise<void>
  recordResponse: (status: number, retryAfter?: string | null) => void
  isThrottled: () => boolean
}

/**
 * 队列级自适应限流协调器：当任意并发请求触发 429 或连续 503 时，
 * 动态激活共享冷却窗口与请求间隔，并随连续成功逐步恢复速度。
 */
export function createAdaptiveCrawlThrottle(
  options: AdaptiveCrawlThrottleOptions = {}
): AdaptiveCrawlThrottle {
  const sleep = options.sleep ?? ((ms, signal) => wait(ms, undefined, { signal }))
  const now = options.now ?? Date.now
  const random = options.random ?? Math.random

  let cooldownUntil = 0
  let nextSlotAt = 0
  let throttleLevel = 0
  let consecutive503 = 0
  let consecutiveSuccesses = 0

  const currentPacingMs = (): number =>
    throttleLevel > 0
      ? Math.min(MAX_PACING_INTERVAL_MS, BASE_PACING_INTERVAL_MS * 2 ** (throttleLevel - 1))
      : 0

  const escalate = (retryAfter?: string | null): void => {
    consecutiveSuccesses = 0
    throttleLevel = Math.min(MAX_THROTTLE_LEVEL, throttleLevel + 1)
    const cooldownDelay = Math.max(
      retryAfterMs(retryAfter ?? null),
      retryBackoffMs(throttleLevel - 1, null, random)
    )
    const target = now() + cooldownDelay
    if (target > cooldownUntil) cooldownUntil = target
    if (cooldownUntil > nextSlotAt) nextSlotAt = cooldownUntil
  }

  return {
    async beforeRequest(): Promise<void> {
      let observedCooldown = 0
      while (true) {
        throwIfAborted(options.signal)
        const current = now()
        if (cooldownUntil > observedCooldown && current < cooldownUntil) {
          const target = cooldownUntil
          observedCooldown = target
          await abortableSleep(target - current, options.signal, sleep)
          continue
        }
        const pacingMs = currentPacingMs()
        if (pacingMs <= 0) return
        const baseline = Math.max(current, observedCooldown)
        const slot = Math.max(baseline, nextSlotAt)
        nextSlotAt = slot + pacingMs
        if (slot <= baseline) return
        await abortableSleep(slot - baseline, options.signal, sleep)
        // 等待期间若其他并发任务再次延长冷却窗口，则继续补齐新增冷却时间。
        if (cooldownUntil <= observedCooldown || now() >= cooldownUntil) return
      }
    },

    recordResponse(status: number, retryAfter?: string | null): void {
      if (status === 429) {
        escalate(retryAfter)
        return
      }
      if (status === 503) {
        consecutive503 += 1
        consecutiveSuccesses = 0
        if (consecutive503 >= REPEATED_503_THRESHOLD || retryAfterMs(retryAfter ?? null) > 0) {
          escalate(retryAfter)
        }
        return
      }
      if (status >= 200 && status < 400) {
        consecutive503 = 0
        if (throttleLevel > 0) {
          consecutiveSuccesses += 1
          if (consecutiveSuccesses >= RECOVERY_SUCCESS_THRESHOLD) {
            consecutiveSuccesses = 0
            throttleLevel -= 1
          }
        }
      }
    },

    isThrottled(): boolean {
      return throttleLevel > 0 || now() < cooldownUntil
    }
  }
}
