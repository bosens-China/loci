import { throwIfAborted } from './abort.js'
import {
  DEFAULT_TEXT_BODY_LIMIT_BYTES,
  NonRetryableBodyError,
  readBoundedText
} from './http-body.js'
import { parsePage } from './page-parser.js'
import { fetchWithRetry } from './retry.js'
import type { CrawledPage, FetchOptions } from './types.js'
import { normalizeUrl } from './url.js'

/** 使用统一重试、SSRF 重定向校验与受限正文读取抓取单个 HTML 页面。 */
export async function fetchHttpPage(
  url: string,
  options: Pick<
    FetchOptions,
    'fetchImpl' | 'maxRetries' | 'sleep' | 'signal' | 'originHostname' | 'lookup'
  > = {}
): Promise<CrawledPage> {
  const response = await fetchWithRetry(url, options)
  throwIfAborted(options.signal)
  const finalUrl = normalizeUrl(response.url || url)
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    return {
      url: finalUrl,
      status: response.status,
      retryAfter: response.headers.get('retry-after')
    }
  }
  let body: string
  try {
    body = await readBoundedText(response, {
      kind: 'html',
      maxBytes: DEFAULT_TEXT_BODY_LIMIT_BYTES,
      signal: options.signal
    })
  } catch (error) {
    throwIfAborted(options.signal)
    if (error instanceof NonRetryableBodyError) {
      return {
        url: finalUrl,
        status: response.status,
        retryAfter: response.headers.get('retry-after'),
        errorMessage: error.message,
        nonRetryable: true
      }
    }
    throw error
  }
  throwIfAborted(options.signal)
  return {
    url: finalUrl,
    status: response.status,
    retryAfter: response.headers.get('retry-after'),
    page: parsePage(body, finalUrl)
  }
}
