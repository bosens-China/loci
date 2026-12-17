import type { CrawlProgress, ExplicitPageResult } from '@loci/core'
import type { AppSettings, HostnameCrawlPolicy } from '@loci/shared'
import type { BrowserInstallPrompt, LocalBrowserCrawler } from './browser-crawler.js'
import type { StoredDocument } from './document-content-database.js'

/** 抓取需要浏览器渲染时按需准备无头浏览器，并在首次安装前汇报明确状态。 */
export async function prepareBrowserForCrawl(options: {
  browser: Pick<LocalBrowserCrawler, 'isInstalled' | 'ensureInstalled'>
  url: string
  progress: () => CrawlProgress
  reportProgress?: (progress: CrawlProgress) => void
  onBrowserMissing?: BrowserInstallPrompt
  signal?: AbortSignal
}): Promise<boolean> {
  if (options.browser.isInstalled()) return true
  options.reportProgress?.({
    ...options.progress(),
    node: {
      id: options.url,
      url: options.url,
      title: '正在首次准备动态页面渲染组件',
      status: 'running'
    }
  })
  await options.browser.ensureInstalled(options.onBrowserMissing, options.signal)
  return true
}

export function emptyCrawlProgress(queued = 0): CrawlProgress {
  return { queued, processed: 0, succeeded: 0, failed: 0, limitReached: false }
}

/** 解析生效的批次间隔（域名策略优先于全局设置）。 */
export function resolveSourceBatchInterval(
  settings: Pick<AppSettings, 'batchIntervalSeconds' | 'batchIntervalMaxSeconds'>,
  policy?: Pick<HostnameCrawlPolicy, 'batchIntervalMinSeconds' | 'batchIntervalMaxSeconds'> | null
): { minSeconds: number; maxSeconds: number } {
  if (
    policy &&
    (policy.batchIntervalMinSeconds !== null || policy.batchIntervalMaxSeconds !== null)
  ) {
    return {
      minSeconds: policy.batchIntervalMinSeconds ?? 0,
      maxSeconds: policy.batchIntervalMaxSeconds ?? 0
    }
  }
  return {
    minSeconds: settings.batchIntervalSeconds,
    maxSeconds: settings.batchIntervalMaxSeconds
  }
}

export function explicitPageProgress(items: readonly ExplicitPageResult[]): CrawlProgress {
  const failures = items.flatMap((item) => (item.failure ? [item.failure] : []))
  return {
    queued: items.length,
    processed: items.length,
    succeeded: items.filter((item) => item.status === 'fetched').length,
    failed: items.filter((item) => item.status !== 'fetched').length,
    limitReached: false,
    ...(failures.length ? { failures } : {})
  }
}

export function mergeExplicitPageProgress(
  progress: CrawlProgress,
  pages: readonly ExplicitPageResult[]
): CrawlProgress {
  return pages.length ? mergeCrawlProgress(progress, explicitPageProgress(pages)) : progress
}

export function mergeCrawlProgress(first: CrawlProgress, second: CrawlProgress): CrawlProgress {
  const failures = [...(first.failures ?? []), ...(second.failures ?? [])]
  return {
    queued: first.queued + second.queued,
    processed: first.processed + second.processed,
    succeeded: first.succeeded + second.succeeded,
    failed: first.failed + second.failed,
    limitReached: first.limitReached || second.limitReached,
    ...(failures.length ? { failures } : {}),
    ...(second.node ? { node: second.node } : {})
  }
}

/** 已在本次整库抓取中处理过的显式页面直接复用结果，避免二次网络请求与重复计数。 */
export function partitionExplicitTargets(
  targets: ReadonlySet<string>,
  documents: readonly StoredDocument[],
  notFoundUrls: ReadonlySet<string>,
  failures: NonNullable<CrawlProgress['failures']>
): { alreadyHandledTargets: ExplicitPageResult[]; remainingTargetUrls: string[] } {
  const docByUrl = new Map(documents.map((doc) => [doc.url, doc]))
  const failureByUrl = new Map(failures.map((failure) => [failure.url, failure]))
  const alreadyHandledTargets: ExplicitPageResult[] = []
  const remainingTargetUrls: string[] = []

  for (const url of targets) {
    const doc = docByUrl.get(url)
    if (doc) {
      alreadyHandledTargets.push({ url, status: 'fetched', document: doc })
    } else if (notFoundUrls.has(url)) {
      alreadyHandledTargets.push({ url, status: 'missing', failure: failureByUrl.get(url) })
    } else if (failureByUrl.has(url)) {
      alreadyHandledTargets.push({ url, status: 'failed', failure: failureByUrl.get(url) })
    } else {
      remainingTargetUrls.push(url)
    }
  }
  return { alreadyHandledTargets, remainingTargetUrls }
}
