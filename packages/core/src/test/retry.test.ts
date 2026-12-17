import { beforeEach, describe, expect, it, vi } from 'vitest'

const { wait } = vi.hoisted(() => ({ wait: vi.fn() }))

vi.mock('node:timers/promises', () => ({ setTimeout: wait }))

import { createAdaptiveCrawlThrottle } from '../adaptive-throttle.js'
import { runCrawlQueue } from '../crawl.js'
import { fetchWithRetry, retryAfterMs, retryBackoffMs } from '../retry.js'

describe('retry', () => {
  beforeEach(() => {
    wait.mockReset().mockImplementation(
      (_milliseconds: number, _value: unknown, options: { signal?: AbortSignal } = {}) =>
        new Promise<void>((_resolve, reject) => {
          const signal = options.signal
          if (signal?.aborted) {
            reject(signal.reason)
            return
          }
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
    )
  })

  it('限制服务端 Retry-After 的最长等待时间', () => {
    expect(retryAfterMs('3600')).toBe(60_000)
    expect(retryAfterMs('-1')).toBe(0)
    expect(retryAfterMs('invalid')).toBe(0)
  })

  it('默认等待把 signal 传给底层 timer 并在取消后停止重试', async () => {
    const controller = new AbortController()
    const fetchImpl = vi.fn(
      async () => new Response(null, { status: 429, headers: { 'retry-after': '3600' } })
    )
    const running = fetchWithRetry('https://example.com', {
      fetchImpl,
      maxRetries: 1,
      signal: controller.signal
    })

    await vi.waitFor(() => expect(wait).toHaveBeenCalledOnce())
    expect(wait).toHaveBeenCalledWith(60_000, undefined, { signal: controller.signal })
    controller.abort(new Error('停止等待'))

    await expect(running).rejects.toThrow()
  })

  it('重试前释放上一次响应正文', async () => {
    const cancel = vi.fn(async () => undefined)
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce({ status: 503, headers: new Headers(), body: { cancel } })
      .mockResolvedValueOnce(new Response('ok'))

    await expect(
      fetchWithRetry('https://example.com', {
        fetchImpl,
        maxRetries: 1,
        sleep: async () => undefined
      })
    ).resolves.toBeInstanceOf(Response)
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('缺少 Retry-After 时采用带抖动的指数退避并尊重更长的 Retry-After', async () => {
    expect(retryBackoffMs(0, null, () => 0)).toBe(500)
    expect(retryBackoffMs(0, null, () => 1)).toBe(750)
    expect(retryBackoffMs(1, null, () => 0)).toBe(1_000)
    expect(retryBackoffMs(2, null, () => 0)).toBe(2_000)
    expect(retryBackoffMs(10, null, () => 0)).toBe(16_000)
    expect(retryBackoffMs(0, '5', () => 0)).toBe(5_000)

    const pauses: number[] = []
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new Error('network reset'))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response('ok'))

    await expect(
      fetchWithRetry('https://example.com', {
        fetchImpl,
        maxRetries: 2,
        sleep: async (ms) => {
          pauses.push(ms)
        }
      })
    ).resolves.toBeInstanceOf(Response)
    expect(pauses).toHaveLength(2)
    expect(pauses[0]).toBeGreaterThanOrEqual(500)
    expect(pauses[1]).toBeGreaterThanOrEqual(1_000)
  })

  it('自适应限流在 429 与连续 503 时激活共享冷却并随连续成功恢复', async () => {
    let clock = 1_000
    const pauses: number[] = []
    const throttle = createAdaptiveCrawlThrottle({
      now: () => clock,
      random: () => 0,
      sleep: async (ms) => {
        pauses.push(ms)
        clock += ms
      }
    })

    await throttle.beforeRequest()
    expect(pauses).toEqual([])

    // 单次无 Retry-After 的 503 不激活队列级限流，连续第二次 503 才触发。
    throttle.recordResponse(503)
    expect(throttle.isThrottled()).toBe(false)
    throttle.recordResponse(503)
    expect(throttle.isThrottled()).toBe(true)

    await throttle.beforeRequest()
    expect(pauses[0]).toBeGreaterThanOrEqual(500)

    // 429 携带更长 Retry-After 时尊重服务端冷却窗口。
    throttle.recordResponse(429, '3')
    const beforeCooldown = pauses.length
    await throttle.beforeRequest()
    expect(pauses[beforeCooldown]).toBe(3_000)

    // 连续成功逐步解除节流等级。
    for (let i = 0; i < 10; i += 1) throttle.recordResponse(200)
    expect(throttle.isThrottled()).toBe(false)
  })

  it('runCrawlQueue 在并发请求命中 429 时跨任务共享冷却暂停', async () => {
    const pauses: number[] = []
    let hit429 = false
    const progress = await runCrawlQueue({
      firstUrl: 'https://docs.example.com/one',
      initialUrls: ['https://docs.example.com/two', 'https://docs.example.com/three'],
      hostname: 'docs.example.com',
      pageLimit: 5,
      concurrency: 2,
      maxRetries: 1,
      fetchMode: 'http',
      sleep: async (ms) => {
        pauses.push(ms)
      },
      fetchPage: async (url) => {
        if (url.endsWith('/one') && !hit429) {
          hit429 = true
          return { url, status: 429, retryAfter: '2' }
        }
        return {
          url,
          status: 200,
          page: { title: url, language: 'en', markdown: `# ${url}`, links: [] }
        }
      },
      onDocument: () => undefined
    })

    expect(progress).toMatchObject({ succeeded: 3, failed: 0 })
    expect(pauses.some((ms) => ms >= 2_000)).toBe(true)
  })
})
