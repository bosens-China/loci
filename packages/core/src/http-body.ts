import { Buffer } from 'node:buffer'
import { throwIfAborted } from './abort.js'

export const DEFAULT_TEXT_BODY_LIMIT_BYTES = 10 * 1024 * 1024
export const OPENAPI_JSON_BODY_LIMIT_BYTES = 32 * 1024 * 1024

export type ExpectedBodyKind = 'html' | 'markdown' | 'xml' | 'json'

/** 非文本或超出安全体积的响应不可重试。 */
export class NonRetryableBodyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'NonRetryableBodyError'
  }
}

const BINARY_MIME_PREFIXES = ['image/', 'audio/', 'video/', 'font/', 'multipart/'] as const
const BINARY_MIMES = new Set([
  'application/pdf',
  'application/zip',
  'application/x-zip-compressed',
  'application/gzip',
  'application/x-gzip',
  'application/x-tar',
  'application/x-7z-compressed',
  'application/x-rar-compressed',
  'application/octet-stream',
  'application/wasm',
  'application/java-archive',
  'application/msword',
  'application/x-msdownload',
  'application/x-apple-diskimage',
  'application/x-executable',
  'application/x-sharedlib',
  'application/x-sqlite3',
  'application/protobuf'
])

export function isSupportedBodyContentType(
  contentTypeHeader: string | null,
  kind: ExpectedBodyKind
): boolean {
  const mime = contentTypeHeader?.split(';')[0]?.trim().toLowerCase() ?? ''
  if (!mime) return true
  if (BINARY_MIME_PREFIXES.some((prefix) => mime.startsWith(prefix))) return false
  if (
    BINARY_MIMES.has(mime) ||
    mime.startsWith('application/vnd.ms-') ||
    mime.startsWith('application/vnd.openxmlformats-')
  ) {
    return false
  }
  if (kind === 'html') {
    return mime === 'text/html' || mime === 'text/plain' || mime === 'application/xhtml+xml'
  }
  if (kind === 'markdown') {
    return (
      mime.startsWith('text/') ||
      mime === 'application/xhtml+xml' ||
      mime === 'application/markdown' ||
      mime === 'application/x-markdown'
    )
  }
  if (kind === 'xml') {
    return (
      mime === 'application/xml' ||
      mime === 'text/xml' ||
      mime === 'text/plain' ||
      mime.endsWith('+xml')
    )
  }
  return (
    mime === 'application/json' ||
    mime === 'text/json' ||
    mime === 'text/plain' ||
    mime.endsWith('+json')
  )
}

/** 流式读取响应文本并强制校验 Content-Type、字节上限与二进制空字节。 */
export async function readBoundedText(
  response: Response,
  options: { kind: ExpectedBodyKind; maxBytes?: number; signal?: AbortSignal }
): Promise<string> {
  const maxBytes = options.maxBytes ?? DEFAULT_TEXT_BODY_LIMIT_BYTES
  const contentType = response.headers.get('content-type')
  if (!isSupportedBodyContentType(contentType, options.kind)) {
    await response.body?.cancel().catch(() => undefined)
    const label = contentType?.split(';')[0]?.trim() || '未知类型'
    throw new NonRetryableBodyError(`不支持的响应内容类型：${label}`)
  }

  const declaredLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await response.body?.cancel().catch(() => undefined)
    throw new NonRetryableBodyError(`响应体积超过安全上限（${formatLimitMb(maxBytes)}）`)
  }

  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let totalBytes = 0

  try {
    while (true) {
      throwIfAborted(options.signal)
      const { done, value } = await reader.read()
      if (done) break
      const chunk = Buffer.from(value)
      totalBytes += chunk.byteLength
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new NonRetryableBodyError(`响应体积超过安全上限（${formatLimitMb(maxBytes)}）`)
      }
      if (chunk.includes(0)) {
        await reader.cancel().catch(() => undefined)
        throw new NonRetryableBodyError('响应包含二进制内容，无法作为文档解析')
      }
      chunks.push(chunk)
    }
  } finally {
    reader.releaseLock()
  }

  throwIfAborted(options.signal)
  return Buffer.concat(chunks, totalBytes).toString('utf8')
}

function formatLimitMb(bytes: number): string {
  return `${Math.round(bytes / 1024 / 1024)} MB`
}
