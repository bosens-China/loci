import { basename, posix } from 'node:path'
import type { Buffer } from 'node:buffer'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { frontmatterFromMarkdown } from 'mdast-util-frontmatter'
import { frontmatter } from 'micromark-extension-frontmatter'
import {
  createPathExclusionMatcher,
  isPathIncluded,
  normalizeIncludePaths,
  type GithubRepository
} from '@loci/shared'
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
import { isRepoPathInScope, normalizeScopePath, toGithubLogicalPathUrl } from './scope.js'
import type { CrawledDocument, CrawlFailure, CrawlProgress } from './types.js'
import {
  isZipEntrySymlink,
  iterateZipEntries,
  openZipFile,
  readZipEntryBuffer,
  ZipEntrySizeLimitError
} from './zip-archive.js'

const githubEntryLimit = 100_000

export interface GithubSourceOptions {
  repository: GithubRepository
  scopePath?: string
  includePaths?: string[] | null
  excludePathPattern?: string | null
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
  title?: string
  unchanged: boolean
}

/** 下载公开仓库默认分支快照，并按目录范围与排除规则提取受限数量的 Markdown 与 MDX 文档。 */
export async function crawlGithubSource(options: GithubSourceOptions): Promise<GithubSourceResult> {
  const fetchImpl = options.fetch ?? fetch
  const metadata = await readGithubRepositoryMetadata(options.repository, fetchImpl, options.signal)
  const archiveLimit = options.archiveLimitBytes ?? DEFAULT_GITHUB_ARCHIVE_LIMIT_BYTES
  const markdownLimit = options.markdownLimitBytes ?? DEFAULT_GITHUB_MARKDOWN_LIMIT_BYTES
  if (metadata.revision === options.previousRevision) {
    return unchangedResult(metadata.defaultBranch, metadata.revision, metadata.name)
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
      title: metadata.name,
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
  title?: string
  markdownLimit: number
}

async function readArchive(options: ArchiveReadOptions): Promise<GithubSourceResult> {
  const zip = await openZipFile(options.archivePath, '无法打开 GitHub ZIP')
  const scopePath = normalizeScopePath(options.scopePath ?? '/')
  const includePaths = normalizeIncludePaths(options.includePaths)
  const isExcluded = createPathExclusionMatcher(options.excludePathPattern)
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
    for await (const entry of iterateZipEntries(zip)) {
      throwIfAborted(options.signal)
      entries += 1
      if (entries > githubEntryLimit)
        throw new Error(`GitHub ZIP 条目超过安全上限 ${githubEntryLimit}`)
      const relativePath = normalizeArchivePath(entry.fileName)
      if (!relativePath || !isMarkdownDocumentPath(relativePath)) continue
      if (!isRepoPathInScope(relativePath, scopePath)) continue
      if (includePaths?.length && !isPathIncluded(`/${relativePath}`, includePaths)) continue
      if (isExcluded?.(toGithubLogicalPathUrl(relativePath))) continue
      if (documents.length + failures.length >= options.pageLimit) {
        limitReached = true
        continue
      }
      const url = githubBlobUrl(options.repository, options.revision, relativePath)
      if (isZipEntrySymlink(entry)) {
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
        buffer = await readZipEntryBuffer(
          zip,
          entry,
          relativePath,
          GITHUB_SINGLE_MARKDOWN_LIMIT_BYTES,
          `Markdown/MDX 文件超过 5 MB 安全上限：${relativePath}`,
          options.signal
        )
      } catch (error) {
        throwIfAborted(options.signal)
        if (error instanceof ZipEntrySizeLimitError) {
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
      const docTitle = extractMarkdownDocumentTitle(markdown, basename(relativePath))
      documents.push({
        url,
        title: docTitle,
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
          title: docTitle,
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
    ...(options.title ? { title: options.title } : {}),
    unchanged: false
  }
}

/** 优先从 frontmatter title 或首个 H1 提取文档标题，缺失时回退为文件名。 */
export function extractMarkdownDocumentTitle(markdown: string, fallback: string): string {
  try {
    const matters: Array<'yaml' | 'toml'> = ['yaml', 'toml']
    const tree = fromMarkdown(markdown, {
      extensions: [frontmatter(matters)],
      mdastExtensions: [frontmatterFromMarkdown(matters)]
    })
    for (const node of tree.children) {
      const nodeType: string = node.type
      if (nodeType !== 'yaml' && nodeType !== 'toml') continue
      const rawValue = Reflect.get(node, 'value')
      if (typeof rawValue !== 'string') continue
      for (const line of rawValue.split(/\r?\n/u)) {
        if (line.length > 4096) continue
        const match = /^\s*title\s*[:=]\s*(.+)$/u.exec(line)
        if (!match?.[1]) continue
        const value = match[1]
          .trim()
          .replace(/^(['"])(.*)\1$/u, '$2')
          .trim()
        if (value) return value
      }
    }
    const h1 = tree.children.find((node) => node.type === 'heading' && node.depth === 1)
    if (h1) {
      const text = extractNodeText(h1)
        .replace(/[\u200B-\u200D\uFEFF]/gu, '')
        .trim()
      if (text) return text
    }
  } catch {
    // 解析失败时安全回退为文件名。
  }
  return fallback
}

function extractNodeText(node: unknown): string {
  if (!node || typeof node !== 'object') return ''
  const value = Reflect.get(node, 'value')
  if (typeof value === 'string') return value
  const children = Reflect.get(node, 'children')
  if (!Array.isArray(children)) return ''
  return children.map(extractNodeText).join('')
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

function unchangedResult(
  defaultBranch: string,
  revision: string,
  title?: string
): GithubSourceResult {
  return {
    documents: [],
    progress: { queued: 0, processed: 0, succeeded: 0, failed: 0, limitReached: false },
    defaultBranch,
    revision,
    ...(title ? { title } : {}),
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
