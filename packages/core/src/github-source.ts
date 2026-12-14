import { basename, posix } from 'node:path'
import { Buffer } from 'node:buffer'
import * as yauzl from 'yauzl'
import type { GithubRepository } from '@loci/shared'
import { throwIfAborted } from './abort.js'
import { rewriteGithubMarkdown } from './github-markdown.js'
import { downloadGithubArchive, readGithubRepositoryMetadata } from './github-download.js'
import {
  DEFAULT_GITHUB_ARCHIVE_LIMIT_BYTES,
  DEFAULT_GITHUB_MARKDOWN_LIMIT_BYTES,
  formatGithubBytes,
  GITHUB_SINGLE_MARKDOWN_LIMIT_BYTES,
  GithubLimitError,
  type GithubBlockedState
} from './github-limits.js'
import type { CrawledDocument, CrawlFailure, CrawlProgress } from './types.js'

const githubEntryLimit = 100_000

class SingleMarkdownEntryLimitError extends Error {
  constructor(relativePath: string) {
    super(`Markdown/MDX 文件超过 5 MB 安全上限：${relativePath}`)
    this.name = 'SingleMarkdownEntryLimitError'
  }
}

export interface GithubSourceOptions {
  repository: GithubRepository
  pageLimit: number
  archiveLimitBytes?: number
  markdownLimitBytes?: number
  previousRevision?: string | null
  blocked?: GithubBlockedState | null
  fetch?: typeof fetch
  signal?: AbortSignal
  onProgress?: (progress: CrawlProgress) => void
}

export interface GithubSourceResult {
  documents: CrawledDocument[]
  progress: CrawlProgress
  defaultBranch: string
  revision: string
  unchanged: boolean
}

/** 下载公开仓库默认分支快照，并只提取受限数量的 Markdown 与 MDX 文档。 */
export async function crawlGithubSource(options: GithubSourceOptions): Promise<GithubSourceResult> {
  const fetchImpl = options.fetch ?? fetch
  const metadata = await readGithubRepositoryMetadata(options.repository, fetchImpl, options.signal)
  const archiveLimit = options.archiveLimitBytes ?? DEFAULT_GITHUB_ARCHIVE_LIMIT_BYTES
  const markdownLimit = options.markdownLimitBytes ?? DEFAULT_GITHUB_MARKDOWN_LIMIT_BYTES
  if (metadata.revision === options.previousRevision) {
    return unchangedResult(metadata.defaultBranch, metadata.revision)
  }
  if (isBlocked(options.blocked, metadata.revision, archiveLimit, markdownLimit)) {
    const blocked = options.blocked!
    throw new GithubLimitError(
      `提交 ${metadata.revision.slice(0, 12)} 已在当前大小上限下同步失败；提高对应上限后可重试`,
      metadata.revision,
      blocked.kind,
      blocked.limitBytes
    )
  }

  const archive = await downloadGithubArchive(
    options.repository,
    metadata.revision,
    archiveLimit,
    fetchImpl,
    options.signal
  )
  try {
    return await readArchive({
      ...options,
      defaultBranch: metadata.defaultBranch,
      revision: metadata.revision,
      archivePath: archive.path,
      markdownLimit
    })
  } finally {
    await archive.cleanup()
  }
}

interface ArchiveReadOptions extends GithubSourceOptions {
  archivePath: string
  defaultBranch: string
  revision: string
  markdownLimit: number
}

async function readArchive(options: ArchiveReadOptions): Promise<GithubSourceResult> {
  const zip = await openZip(options.archivePath)
  const documents: CrawledDocument[] = []
  const failures: CrawlFailure[] = []
  let entries = 0
  let markdownBytes = 0
  let limitReached = false

  const recordFailure = (relativePath: string, url: string, failure: CrawlFailure): void => {
    failures.push(failure)
    report(options, documents.length, failures, documents.length + failures.length, limitReached, {
      id: relativePath,
      url,
      title: basename(relativePath),
      status: 'failed'
    })
  }

  try {
    for await (const entry of zipEntries(zip)) {
      throwIfAborted(options.signal)
      entries += 1
      if (entries > githubEntryLimit)
        throw new Error(`GitHub ZIP 条目超过安全上限 ${githubEntryLimit}`)
      const relativePath = normalizeArchivePath(entry.fileName)
      if (!relativePath || !isMarkdownDocumentPath(relativePath)) continue
      if (documents.length + failures.length >= options.pageLimit) {
        limitReached = true
        continue
      }
      const url = githubBlobUrl(options.repository, options.revision, relativePath)
      if (isSymlink(entry)) {
        recordFailure(relativePath, url, {
          url,
          reason: 'request_error',
          message: `GitHub ZIP 包含不支持的 Markdown/MDX 软链接：${relativePath}`,
          retryable: false
        })
        continue
      }
      if (entry.uncompressedSize > GITHUB_SINGLE_MARKDOWN_LIMIT_BYTES) {
        recordFailure(relativePath, url, {
          url,
          reason: 'request_error',
          message: `Markdown/MDX 文件超过 5 MB 安全上限：${relativePath}`,
          retryable: false
        })
        continue
      }
      let buffer: Buffer
      try {
        buffer = await readEntry(
          zip,
          entry,
          relativePath,
          GITHUB_SINGLE_MARKDOWN_LIMIT_BYTES,
          options.signal
        )
      } catch (error) {
        throwIfAborted(options.signal)
        if (error instanceof SingleMarkdownEntryLimitError) {
          recordFailure(relativePath, url, {
            url,
            reason: 'request_error',
            message: error.message,
            retryable: false
          })
          continue
        }
        throw error
      }
      throwIfAborted(options.signal)
      markdownBytes += buffer.byteLength
      if (markdownBytes > options.markdownLimit) {
        throw new GithubLimitError(
          `Markdown/MDX 总大小超过 ${formatGithubBytes(options.markdownLimit)} 上限`,
          options.revision,
          'markdown',
          options.markdownLimit
        )
      }
      const markdown = buffer.toString('utf8')
      if (isGitLfsPointer(markdown)) {
        recordFailure(relativePath, url, {
          url,
          reason: 'git_lfs_unsupported',
          message: `Git LFS Markdown/MDX 不受支持：${relativePath}`,
          retryable: false
        })
        continue
      }
      documents.push({
        url,
        title: basename(relativePath),
        language: 'und',
        markdown: isMarkdownPath(relativePath)
          ? safeRewriteGithubMarkdown(markdown, {
              repository: options.repository,
              revision: options.revision,
              relativePath
            })
          : markdown,
        crawledAt: new Date().toISOString(),
        fetchMode: 'http',
        relativePath
      })
      report(
        options,
        documents.length,
        failures,
        documents.length + failures.length,
        limitReached,
        {
          id: relativePath,
          url,
          title: basename(relativePath),
          status: 'success'
        }
      )
    }
  } finally {
    zip.close()
  }
  const progress = toProgress(
    documents.length,
    failures,
    documents.length + failures.length,
    limitReached
  )
  options.onProgress?.(progress)
  return {
    documents,
    progress,
    defaultBranch: options.defaultBranch,
    revision: options.revision,
    unchanged: false
  }
}

function safeRewriteGithubMarkdown(
  markdown: string,
  context: Parameters<typeof rewriteGithubMarkdown>[1]
): string {
  try {
    return rewriteGithubMarkdown(markdown, context)
  } catch {
    return markdown
  }
}

function openZip(path: string): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.open(path, { lazyEntries: true, validateEntrySizes: true }, (error, zip) => {
      if (error || !zip) reject(error ?? new Error('无法打开 GitHub ZIP'))
      else resolve(zip)
    })
  })
}

async function* zipEntries(zip: yauzl.ZipFile): AsyncGenerator<yauzl.Entry> {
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

function readEntry(
  zip: yauzl.ZipFile,
  entry: yauzl.Entry,
  relativePath: string,
  limit: number,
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
        if (total > limit) stream.destroy(new SingleMarkdownEntryLimitError(relativePath))
        else chunks.push(Buffer.from(chunk))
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

function normalizeArchivePath(fileName: string): string | null {
  if (fileName.endsWith('/')) return null
  const normalized = posix.normalize(fileName.replace(/\\/g, '/'))
  if (normalized.startsWith('/') || normalized === '..' || normalized.startsWith('../')) {
    throw new Error(`GitHub ZIP 包含不安全路径：${fileName}`)
  }
  const segments = normalized.split('/').filter(Boolean)
  if (segments.length < 2 || segments.some((segment) => segment === '..')) return null
  return segments.slice(1).join('/')
}

function isSymlink(entry: yauzl.Entry): boolean {
  const mode = entry.externalFileAttributes >>> 16
  return (mode & 0o170000) === 0o120000
}

function isGitLfsPointer(markdown: string): boolean {
  return markdown.startsWith('version https://git-lfs.github.com/spec/v1\n')
}

function isMarkdownDocumentPath(relativePath: string): boolean {
  return /\.mdx?$/iu.test(relativePath)
}

function isMarkdownPath(relativePath: string): boolean {
  return /\.md$/iu.test(relativePath)
}

function githubBlobUrl(
  repository: GithubRepository,
  revision: string,
  relativePath: string
): string {
  const path = relativePath.split('/').map(encodeURIComponent).join('/')
  return `https://github.com/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.repo)}/blob/${encodeURIComponent(revision)}/${path}`
}

function report(
  options: GithubSourceOptions,
  succeeded: number,
  failures: CrawlFailure[],
  processed: number,
  limitReached: boolean,
  node: NonNullable<CrawlProgress['node']>
): void {
  options.onProgress?.({
    ...toProgress(succeeded, failures, processed, limitReached),
    node
  })
}

function toProgress(
  succeeded: number,
  failures: CrawlFailure[],
  processed: number,
  limitReached: boolean
): CrawlProgress {
  return {
    queued: processed,
    processed,
    succeeded,
    failed: failures.length,
    limitReached,
    failures: failures.length ? [...failures] : undefined
  }
}

function unchangedResult(defaultBranch: string, revision: string): GithubSourceResult {
  return {
    documents: [],
    progress: { queued: 0, processed: 0, succeeded: 0, failed: 0, limitReached: false },
    defaultBranch,
    revision,
    unchanged: true
  }
}

function isBlocked(
  blocked: GithubBlockedState | null | undefined,
  revision: string,
  archiveLimit: number,
  markdownLimit: number
): boolean {
  if (!blocked || blocked.revision !== revision) return false
  const currentLimit = blocked.kind === 'archive' ? archiveLimit : markdownLimit
  return currentLimit <= blocked.limitBytes
}
