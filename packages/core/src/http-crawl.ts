import { createPathExclusionMatcher, DOCUMENT_SOURCE_LIMITS } from '@loci/shared'
import { CRAWL_EXECUTION_DEFAULTS } from './crawl-executor.js'
import { runCrawlQueue } from './crawl.js'
import { fetchHttpPage } from './http-page.js'
import { discoverSitemapUrls } from './sitemap.js'
import type { CrawlProgress, HttpCrawlOptions } from './types.js'

/** 使用 HTTP 抓取整站或指定子树，优先以 Sitemap 作为权威发现清单。 */
export async function crawlHttpSource(options: HttpCrawlOptions): Promise<CrawlProgress> {
  const sitemapDiscoveryLimit =
    options.excludePathPattern || options.includePaths?.length
      ? DOCUMENT_SOURCE_LIMITS.pageLimit.max
      : options.pageLimit
  const discoveredSitemapUrls = await discoverSitemapUrls(
    options.firstUrl,
    options.hostname,
    sitemapDiscoveryLimit,
    {
      fetchImpl: options.fetch,
      lookup: options.lookup,
      maxRetries: options.maxRetries,
      sleep: options.sleep,
      signal: options.signal
    },
    options.scopePath
  )
  const isExcluded = createPathExclusionMatcher(options.excludePathPattern)
  const sitemapUrls = isExcluded
    ? discoveredSitemapUrls.filter((url) => !isExcluded(url))
    : discoveredSitemapUrls
  return runCrawlQueue({
    ...options,
    concurrency: options.concurrency ?? CRAWL_EXECUTION_DEFAULTS.httpConcurrency,
    fetchMode: 'http',
    sitemapUrls,
    followPageLinks: sitemapUrls.length === 0,
    fetchPage: (url) =>
      fetchHttpPage(url, {
        fetchImpl: options.fetch,
        lookup: options.lookup,
        originHostname: options.hostname,
        maxRetries: 0,
        sleep: options.sleep,
        signal: options.signal
      })
  })
}
