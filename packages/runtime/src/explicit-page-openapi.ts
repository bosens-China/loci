import {
  fetchOpenApiTargetDocuments,
  looksLikeOpenApiDocumentationUrl,
  type CrawlProgress
} from '@loci/core'
import { parseOpenApiUrlHint, type ForegroundCrawlState } from '@loci/shared'
import { crawlRequestKey } from './crawl-task-coordinator.js'
import type { LociDatabase, SourceConfig } from './database.js'
import type { StoredDocument } from './document-content-database.js'
import type { ExplicitPageWriteResult } from './explicit-page-database.js'
import { waitForCrawlLockRelease, waitForExternalCrawl } from './external-crawl.js'
import {
  CrawlCancelledError,
  RuntimeLockedError,
  acquireRunningCrawl,
  isEditRuntimeLock
} from './runtime-lock.js'

export interface OpenApiExplicitResolution {
  handledUrls: Set<string>
  items: ExplicitPageWriteResult[]
  iconUrl: string | null
  title?: string
  documents: StoredDocument[]
}

/** 纯同步预判请求列表中是否包含同源 OpenAPI hash 深链候选，避免无锁先发起网络请求。 */
export function hasOpenApiHashCandidateUrls(
  source: SourceConfig,
  requestedUrls: readonly string[]
): boolean {
  return requestedUrls.some((rawUrl) => {
    try {
      const parsed = new URL(rawUrl)
      return (
        parsed.hostname.toLowerCase() === source.hostname.toLowerCase() &&
        looksLikeOpenApiDocumentationUrl(rawUrl) &&
        Boolean(parseOpenApiUrlHint(rawUrl))
      )
    } catch {
      return false
    }
  })
}

/**
 * 在指定页面抓取前拦截 Knife4j/Swagger/Loci hash 深链：
 * 先取得库级抓取锁并登记活跃运行记录与 `activePages`（支持跨进程取消与单飞），
 * 再用 `lock.signal` 下载解析 OpenAPI 规范与递归 `$ref` 模型闭包并原子提交。
 */
export async function handleOpenApiHashExplicitFetch(options: {
  database: LociDatabase
  dataDir: string
  owner: string
  detached?: boolean
  activePages?: Map<string, ForegroundCrawlState & { runId: string }>
  sourceId: string
  source: SourceConfig
  requestedUrls: readonly string[]
  signal?: AbortSignal
  onProgress?: (progress: CrawlProgress) => void
}): Promise<{
  runId: string
  handledUrls: Set<string>
  items: ExplicitPageWriteResult[]
  progress: CrawlProgress
} | null> {
  if (!hasOpenApiHashCandidateUrls(options.source, options.requestedUrls)) {
    return null
  }

  let lock
  while (!lock) {
    try {
      lock = acquireRunningCrawl(
        options.dataDir,
        options.sourceId,
        `${options.owner} 指定页面抓取`,
        options.signal,
        options.detached
      )
    } catch (error) {
      if (
        options.detached ||
        !(error instanceof RuntimeLockedError) ||
        error.key !== `crawl-${options.sourceId}` ||
        !error.record
      ) {
        throw error
      }
      if (!isEditRuntimeLock(error.record)) {
        try {
          await waitForExternalCrawl(
            options.database,
            options.sourceId,
            options.onProgress,
            options.signal,
            {
              dataDir: options.dataDir,
              record: error.record
            }
          )
        } catch (waitError) {
          if (options.signal?.aborted || waitError instanceof CrawlCancelledError) throw waitError
          // 现有整库任务失败也不应吞掉本次 OpenAPI 深链抓取请求，锁释放后继续重试获取锁。
        }
      }
      await waitForCrawlLockRelease(options.dataDir, options.sourceId, options.signal)
    }
  }

  const signal = lock.signal
  let runId = ''
  const initialProgress: CrawlProgress = {
    queued: 0,
    processed: 0,
    succeeded: 0,
    failed: 0,
    limitReached: false,
    node: {
      id: options.requestedUrls[0] ?? options.source.firstUrl,
      url: options.requestedUrls[0] ?? options.source.firstUrl,
      title: '正在解析 OpenAPI 深链',
      status: 'running'
    }
  }
  const syncActive = (progress: CrawlProgress): void => {
    if (!runId) return
    options.database.updateCrawlRunProgress(runId, progress)
    options.activePages?.set(options.sourceId, {
      libraryId: options.sourceId,
      runId,
      kind: 'pages',
      status: 'running',
      error: null,
      progress
    })
  }
  let currentProgress = initialProgress
  try {
    signal.throwIfAborted()
    runId = options.database.startCrawlRun(
      options.sourceId,
      'pages',
      lock.runId,
      crawlRequestKey('pages', options.requestedUrls)
    )
    // 在发起网络请求前先发布活跃进度，确保跨进程取消与异步子进程握手立即生效。
    syncActive(initialProgress)
    options.onProgress?.(initialProgress)

    const resolved = await resolveOpenApiHashTargets(
      options.database.getSourceConfig(options.sourceId),
      options.requestedUrls,
      signal
    )
    signal.throwIfAborted()
    if (!resolved.handledUrls.size) {
      // 远端并非 OpenAPI 规范（如普通 SPA /doc.html），结束本次占位 run 后交给普通页面抓取。
      options.database.finishCrawlRun(runId, 'completed', initialProgress, null)
      return null
    }

    const docCount = resolved.documents.length
    const finalProgress: CrawlProgress = {
      queued: docCount,
      processed: docCount,
      succeeded: docCount,
      failed: 0,
      limitReached: false
    }
    currentProgress = finalProgress
    options.database.commitSourceCrawl(options.sourceId, {
      documents: resolved.documents,
      deletedUrls: [],
      replaceAll: false,
      preserveExistingOpenApi: true,
      run: { id: runId, progress: finalProgress },
      resolution: {
        firstUrl: options.source.firstUrl,
        mode: 'http',
        iconUrl: resolved.iconUrl,
        discovery: 'openapi',
        title: resolved.title
      }
    })
    options.onProgress?.(finalProgress)
    return {
      runId,
      handledUrls: resolved.handledUrls,
      items: resolved.items,
      progress: finalProgress
    }
  } catch (error) {
    if (runId) {
      const message = error instanceof Error ? error.message : 'OpenAPI 深链写入失败'
      options.database.finishCrawlRun(
        runId,
        signal.aborted ? 'cancelled' : 'failed',
        currentProgress,
        message
      )
    }
    throw error
  } finally {
    options.activePages?.delete(options.sourceId)
    lock.release()
  }
}

export async function resolveOpenApiHashTargets(
  source: SourceConfig,
  requestedUrls: readonly string[],
  signal?: AbortSignal
): Promise<OpenApiExplicitResolution> {
  const handledUrls = new Set<string>()
  const items: ExplicitPageWriteResult[] = []
  const documentsList: StoredDocument[] = []
  let iconUrl: string | null = null
  let title: string | undefined

  const seenDocs = new Set<string>()
  for (const rawUrl of requestedUrls) {
    let parsed: URL
    try {
      parsed = new URL(rawUrl)
    } catch {
      continue
    }
    if (parsed.hostname.toLowerCase() !== source.hostname.toLowerCase()) continue
    if (!looksLikeOpenApiDocumentationUrl(rawUrl) || !parseOpenApiUrlHint(rawUrl)) continue

    const resolved = await fetchOpenApiTargetDocuments(rawUrl, source.hostname, {
      excludePathPattern: source.excludePathPattern,
      signal
    })
    if (!resolved) continue
    handledUrls.add(rawUrl)
    iconUrl ??= resolved.iconUrl
    title ??= resolved.title
    for (const doc of resolved.documents) {
      if (seenDocs.has(doc.url)) continue
      seenDocs.add(doc.url)
      documentsList.push({ ...doc, sourceId: source.id })
    }
    items.push({
      url: rawUrl,
      status: 'updated',
      message: `已按 OpenAPI 深链映射 ${resolved.matchedPaths.length} 个条目（共写入 ${resolved.documents.length} 篇含概览/依赖模型）`
    })
  }
  return {
    handledUrls,
    items,
    iconUrl,
    ...(title ? { title } : {}),
    documents: documentsList
  }
}
