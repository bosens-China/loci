import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import * as yauzl from 'yauzl'
import { ZipFile as OutputZip } from 'yazl'
import { throwIfAborted } from './abort.js'

export interface ZipArchiveEntry {
  path: string
  buffer: Buffer
  mtime?: Date
}

/** ZIP 格式共用的有界读写原语；具体文件清单和校验策略仍由各归档模块负责。 */
export async function createZipArchive(
  entries: readonly ZipArchiveEntry[],
  maxBytes = Number.POSITIVE_INFINITY,
  tooLargeMessage = '归档过大'
): Promise<Buffer> {
  const zip = new OutputZip()
  const output = collectArchiveStream(zip.outputStream, maxBytes, tooLargeMessage)
  for (const entry of entries) {
    if (entry.mtime) zip.addBuffer(entry.buffer, entry.path, { mtime: entry.mtime })
    else zip.addBuffer(entry.buffer, entry.path)
  }
  zip.end()
  return output
}

export async function collectArchiveStream(
  stream: NodeJS.ReadableStream,
  maxBytes = Number.POSITIVE_INFINITY,
  tooLargeMessage = '归档过大'
): Promise<Buffer> {
  const chunks: Buffer[] = []
  let total = 0
  try {
    for await (const chunk of stream) {
      const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      total += value.length
      if (total > maxBytes) throw new Error(tooLargeMessage)
      chunks.push(value)
    }
  } catch (error) {
    if ('destroy' in stream && typeof stream.destroy === 'function') stream.destroy()
    throw error
  }
  return Buffer.concat(chunks)
}

export function requireArchiveFile(
  files: ReadonlyMap<string, Buffer>,
  path: string,
  missingMessage: string
): Buffer {
  const value = files.get(path)
  if (!value) throw new Error(missingMessage)
  return value
}

export function readArchiveJson(buffer: Buffer, invalidMessage: string): unknown {
  try {
    return JSON.parse(buffer.toString('utf8')) as unknown
  } catch {
    throw new Error(invalidMessage)
  }
}

export function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex')
}

export class ZipEntrySizeLimitError extends Error {
  constructor(
    readonly entryPath: string,
    message: string
  ) {
    super(message)
    this.name = 'ZipEntrySizeLimitError'
  }
}

/** 以惰性条目流方式打开 ZIP，避免一次性展开大归档。 */
export function openZipFile(
  path: string,
  errorMessage = '无法打开 ZIP 文件'
): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.open(path, { lazyEntries: true, validateEntrySizes: true }, (error, zip) => {
      if (error || !zip) reject(error ?? new Error(errorMessage))
      else resolve(zip)
    })
  })
}

export async function* iterateZipEntries(zip: yauzl.ZipFile): AsyncGenerator<yauzl.Entry> {
  while (true) {
    const entry = await new Promise<yauzl.Entry | null>((resolve, reject) => {
      const onEntry = (value: yauzl.Entry): void => finish(() => resolve(value))
      const onEnd = (): void => finish(() => resolve(null))
      const onError = (error: Error): void => finish(() => reject(error))
      const finish = (action: () => void): void => {
        zip.off('entry', onEntry)
        zip.off('end', onEnd)
        zip.off('error', onError)
        action()
      }
      zip.once('entry', onEntry)
      zip.once('end', onEnd)
      zip.once('error', onError)
      zip.readEntry()
    })
    if (!entry) return
    yield entry
  }
}

export function readZipEntryBuffer(
  zip: yauzl.ZipFile,
  entry: yauzl.Entry,
  entryPath: string,
  limitBytes: number,
  tooLargeMessage: string,
  signal?: AbortSignal
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    throwIfAborted(signal)
    zip.openReadStream(entry, (error, stream) => {
      if (error || !stream) {
        reject(error ?? new Error(`无法读取 ZIP 条目：${entry.fileName}`))
        return
      }
      const chunks: Buffer[] = []
      let total = 0
      const abort = (): void => {
        stream.destroy(signal?.reason instanceof Error ? signal.reason : new Error('操作已取消'))
      }
      signal?.addEventListener('abort', abort, { once: true })
      stream.on('data', (chunk: Buffer) => {
        total += chunk.byteLength
        if (total > limitBytes) {
          stream.destroy(new ZipEntrySizeLimitError(entryPath, tooLargeMessage))
        } else {
          chunks.push(Buffer.from(chunk))
        }
      })
      stream.once('error', (streamError) => {
        signal?.removeEventListener('abort', abort)
        reject(streamError)
      })
      stream.once('end', () => {
        signal?.removeEventListener('abort', abort)
        resolve(Buffer.concat(chunks, total))
      })
    })
  })
}

export function isZipEntrySymlink(entry: yauzl.Entry): boolean {
  const mode = entry.externalFileAttributes >>> 16
  return (mode & 0o170000) === 0o120000
}
