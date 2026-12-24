import { setTimeout as wait } from 'node:timers/promises'
import { abortableSleep, throwIfAborted } from './abort.js'
import { NonRetryableBodyError } from './http-body.js'
import { assertSafeTargetUrl, SsrfBlockedError } from './ssrf.js'
import type { FetchOptions } from './types.js'

const MAX_RETRY_AFTER_MS = 60_000
const BASE_RETRY_BACKOFF_MS = 500
const MAX_RETRY_BACKOFF_MS = 16_000
const MAX_REDIRECT_HOPS = 10
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

export class NonRetryableFetchError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'NonRetryableFetchError'
  }
}

export function isNonRetryableError(error: unknown): boolean {
  return (
    error instanceof SsrfBlockedError ||
    error instanceof NonRetryableFetchError ||
    error instanceof NonRetryableBodyError
  )
}

/** 带超时、逐跳重定向 SSRF 校验与退避重试的统一 HTTP 请求入口。 */
export async function fetchWithRetry(url: string, options: FetchOptions = {}): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? 30_000
  const maxRetries = options.maxRetries ?? 3
  const fetchImpl = options.fetchImpl ?? fetch
  const sleep = options.sleep ?? defaultSleep
  const originHostname = options.originHostname ?? safeHostname(url)

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    throwIfAborted(options.signal)
    try {
      const response = await fetchFollowingSafeRedirects(url, {
        fetchImpl,
        timeoutMs,
        signal: options.signal,
        headers: options.headers,
        originHostname,
        skipDnsLookup: Boolean(options.fetchImpl && options.fetchImpl !== globalThis.fetch),
        lookup: options.lookup
      })
      if (!isRetryableStatus(response.status) || attempt === maxRetries) return response
      await response.body?.cancel().catch(() => undefined)
      await abortableSleep(
        retryBackoffMs(attempt, response.headers.get('retry-after')),
        options.signal,
        sleep
      )
    } catch (error) {
      throwIfAborted(options.signal)
      if (isNonRetryableError(error) || attempt === maxRetries) throw error
      await abortableSleep(retryBackoffMs(attempt), options.signal, sleep)
    }
  }
  throw new Error('抓取任务未返回结果')
}

async function fetchFollowingSafeRedirects(
  initialUrl: string,
  options: {
    fetchImpl: typeof fetch
    timeoutMs: number
    signal?: AbortSignal
    headers?: HeadersInit
    originHostname?: string
    skipDnsLookup: boolean
    lookup?: FetchOptions['lookup']
  }
): Promise<Response> {
  let currentUrl = initialUrl
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    throwIfAborted(options.signal)
    await assertSafeTargetUrl(currentUrl, {
      originHostname: options.originHostname,
      skipDnsLookup: options.skipDnsLookup,
      lookup: options.lookup
    })
    const timeoutSignal = AbortSignal.timeout(options.timeoutMs)
    const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal
    const response = await options.fetchImpl(currentUrl, {
      signal,
      redirect: 'manual',
      ...(options.headers ? { headers: options.headers } : {})
    })
    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers?.get('location')?.trim()
      await response.body?.cancel().catch(() => undefined)
      if (!location) return attachResolvedUrl(response, initialUrl, currentUrl)
      if (hop === MAX_REDIRECT_HOPS) {
        throw new NonRetryableFetchError('页面重定向次数超过安全上限')
      }
      try {
        currentUrl = new URL(location, currentUrl).toString()
      } catch {
        throw new NonRetryableFetchError('页面返回了无效的重定向地址')
      }
      continue
    }
    if (response.url && response.url !== currentUrl) {
      await assertSafeTargetUrl(response.url, {
        originHostname: options.originHostname,
        skipDnsLookup: options.skipDnsLookup,
        lookup: options.lookup
      })
    }
    return attachResolvedUrl(response, initialUrl, currentUrl)
  }
  throw new NonRetryableFetchError('页面重定向次数超过安全上限')
}

function attachResolvedUrl(response: Response, initialUrl: string, resolvedUrl: string): Response {
  if (resolvedUrl !== initialUrl && !response.url) {
    try {
      Object.defineProperty(response, 'url', { value: resolvedUrl, configurable: true })
    } catch {
      // 只读自定义响应对象无法覆盖 url 属性时保持原样。
    }
  }
  return response
}

function safeHostname(input: string): string | undefined {
  try {
    return new URL(input).hostname
  } catch {
    return undefined
  }
}

export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500
}

export function retryAfterMs(value: string | null): number {
  if (!value) return 0
  const seconds = Number(value)
  if (Number.isFinite(seconds)) return clampRetryAfter(seconds * 1000)
  const date = Date.parse(value)
  return Number.isFinite(date) ? clampRetryAfter(date - Date.now()) : 0
}

/** 计算带抖动的指数退避时长，并优先尊重更长的服务端 Retry-After。 */
export function retryBackoffMs(
  attempt: number,
  retryAfterHeader?: string | null,
  random: () => number = Math.random
): number {
  const normalizedAttempt = Number.isFinite(attempt) ? Math.max(0, Math.floor(attempt)) : 0
  const base = Math.min(MAX_RETRY_BACKOFF_MS, BASE_RETRY_BACKOFF_MS * 2 ** normalizedAttempt)
  const sample = random()
  const unitRandom = Math.min(1, Math.max(0, Number.isFinite(sample) ? sample : 0))
  const jitter = Math.floor(unitRandom * Math.min(BASE_RETRY_BACKOFF_MS, base * 0.5))
  const exponentialDelay = Math.min(MAX_RETRY_AFTER_MS, base + jitter)
  return Math.max(retryAfterMs(retryAfterHeader ?? null), exponentialDelay)
}

function clampRetryAfter(milliseconds: number): number {
  return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, milliseconds))
}

function defaultSleep(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return wait(milliseconds, undefined, { signal })
}
