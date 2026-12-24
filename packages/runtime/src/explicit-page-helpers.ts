import type { CrawlProgress } from '@loci/core'
import type { LociDatabase } from './database.js'
import type { ExplicitPageWriteResult } from './explicit-page-database.js'
import { emptyCrawlProgress } from './crawl-progress-utils.js'
import type { ExplicitPageFetchResult } from './explicit-page-service.js'

export function reportInvalidPages(
  items: readonly ExplicitPageWriteResult[],
  total: number,
  onProgress?: (progress: CrawlProgress) => void
): void {
  items.forEach((item, index) =>
    onProgress?.({
      queued: total,
      processed: index + 1,
      succeeded: 0,
      failed: index + 1,
      limitReached: false,
      node: { id: item.url, url: item.url, title: item.url, status: 'failed' }
    })
  )
}

export function resultFromRecentInvalidRun(
  database: LociDatabase,
  sourceId: string,
  requestKey: string,
  requestedAt: string
): ExplicitPageFetchResult | undefined {
  const latest = database.getLatestCrawlRun(sourceId)
  if (
    !latest ||
    latest.requestKey !== requestKey ||
    !latest.startedAt ||
    latest.startedAt < requestedAt
  ) {
    return undefined
  }
  return { runId: latest.id, items: [], progress: emptyCrawlProgress() }
}

export function resultFromRecentTargets(
  database: LociDatabase,
  sourceId: string,
  urls: readonly string[],
  requestedAt: string
): ExplicitPageFetchResult | undefined {
  const targets = new Map(
    database.listExplicitPageTargets(sourceId).map((item) => [item.url, item])
  )
  const selected = urls.map((url) => targets.get(url))
  if (selected.some((target) => !target?.lastCrawledAt || target.lastCrawledAt < requestedAt)) {
    return undefined
  }
  const items: ExplicitPageWriteResult[] = selected.map((target, index) => ({
    url: urls[index] ?? '',
    status:
      target?.status === 'missing'
        ? 'missing'
        : target?.status === 'failed'
          ? 'failed'
          : 'unchanged',
    ...(target?.lastError ? { message: target.lastError } : {})
  }))
  return {
    runId: database.listCrawlHistory(sourceId)[0]?.id ?? '',
    items,
    progress: targetProgress(items)
  }
}

export function targetProgress(items: readonly ExplicitPageWriteResult[]): CrawlProgress {
  return {
    queued: items.length,
    processed: items.length,
    succeeded: items.filter((item) => !['missing', 'failed'].includes(item.status)).length,
    failed: items.filter((item) => ['missing', 'failed'].includes(item.status)).length,
    limitReached: false
  }
}

export function addInvalidProgress(progress: CrawlProgress, count: number): CrawlProgress {
  return {
    ...progress,
    queued: progress.queued + count,
    processed: progress.processed + count,
    failed: progress.failed + count
  }
}
