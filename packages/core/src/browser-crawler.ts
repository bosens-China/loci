import { BrowserPool, PlaywrightPlugin, type BrowserPoolOptions } from '@crawlee/browser-pool'
import type { Browser, BrowserType, LaunchOptions, Page, Request } from 'playwright-core'
import { isAllowedNavigation, normalizeUrl, parsePage } from './crawl.js'
import { waitForStableContent, type RenderedCrawler, type RenderedPageRequest } from './rendered.js'
import { assertSafeTargetUrl, SsrfBlockedError, type HostAddressLookup } from './ssrf.js'
import type { CrawledPage } from './types.js'

export interface BrowserCrawlerOptions {
  executablePath?: string
  endpoint?: string
  lookup?: HostAddressLookup
  guardRequest?: (url: string, navigation: boolean, request: RenderedPageRequest) => Promise<void>
}

/** 远端连接沿用同一浏览器池生命周期，不另建抓取和重试实现。 */
class RemotePlaywrightPlugin extends PlaywrightPlugin {
  constructor(
    browserType: BrowserType,
    private readonly endpoint: string
  ) {
    super(browserType, { useIncognitoPages: true })
  }

  protected override _launch(): Promise<Browser> {
    return this.library.connect(this.endpoint, { timeout: 30_000 })
  }
}

/** 本机与 Server 共用页面隔离、SSRF 子资源拦截、稳定正文等待和浏览器池回收。 */
export class PooledBrowserCrawler implements RenderedCrawler {
  private poolPromise?: Promise<BrowserPool<BrowserPoolOptions<PlaywrightPlugin>>>

  constructor(private readonly options: BrowserCrawlerOptions = {}) {}

  private getPool(): Promise<BrowserPool<BrowserPoolOptions<PlaywrightPlugin>>> {
    if (!this.poolPromise) {
      const created = this.createPool().catch((error) => {
        if (this.poolPromise === created) this.poolPromise = undefined
        throw error
      })
      this.poolPromise = created
    }
    return this.poolPromise
  }

  private async createPool(): Promise<BrowserPool<BrowserPoolOptions<PlaywrightPlugin>>> {
    // Playwright 必须在运行时设置受管缓存目录之后加载，否则 registry 会锁定系统默认路径。
    const { chromium } = await import('playwright-core')
    const options = this.options
    const launchOptions: LaunchOptions = { headless: true, executablePath: options.executablePath }
    return new BrowserPool({
      browserPlugins: [
        options.endpoint
          ? new RemotePlaywrightPlugin(chromium, options.endpoint)
          : new PlaywrightPlugin(chromium, { useIncognitoPages: true, launchOptions })
      ],
      useFingerprints: false,
      maxOpenPagesPerBrowser: 5,
      retireBrowserAfterPageCount: 100,
      closeInactiveBrowserAfterSecs: 30
    })
  }

  async fetchPage(url: string, request: RenderedPageRequest = {}): Promise<CrawledPage> {
    request.signal?.throwIfAborted()
    const originHostname = request.hostname ?? safeHostname(url)
    await assertSafeTargetUrl(url, { originHostname, lookup: this.options.lookup })
    await this.options.guardRequest?.(url, true, request)

    const pool = await this.getPool()
    const page: Page = await pool.newPage({ pageOptions: { acceptDownloads: false } })
    const abort = (): void => {
      void page.close().catch(() => undefined)
    }
    request.signal?.addEventListener('abort', abort, { once: true })
    const pending = new Set<Request>()
    let outOfScopeNavigationUrl: string | undefined
    let blockedNavigationError: Error | undefined

    try {
      request.signal?.throwIfAborted()
      page.setDefaultTimeout(30_000)
      page.setDefaultNavigationTimeout(30_000)
      page.on('popup', (popup) => void popup.close())
      page.on('download', (download) => void download.cancel())
      page.on('request', (item) => {
        if (['document', 'script', 'fetch', 'xhr'].includes(item.resourceType())) pending.add(item)
      })
      page.on('requestfinished', (item) => pending.delete(item))
      page.on('requestfailed', (item) => pending.delete(item))
      await page.route('**/*', async (route) => {
        const current = route.request()
        const currentUrl = current.url()
        const mainFrameNavigation =
          current.isNavigationRequest() && current.frame() === page.mainFrame()
        try {
          await assertSafeTargetUrl(currentUrl, {
            originHostname,
            allowBrowserInlineScheme: !current.isNavigationRequest(),
            lookup: this.options.lookup
          })
          await this.options.guardRequest?.(currentUrl, current.isNavigationRequest(), request)
          if (
            mainFrameNavigation &&
            !isAllowedNavigation(currentUrl, request.hostname, request.scopePath)
          ) {
            outOfScopeNavigationUrl ??= currentUrl
            await route.abort('blockedbyclient').catch(() => undefined)
            return
          }
          await route.continue()
        } catch (error) {
          if (mainFrameNavigation) {
            blockedNavigationError ??=
              error instanceof Error ? error : new SsrfBlockedError('页面导航被安全策略拦截')
          }
          await route.abort('blockedbyclient').catch(() => undefined)
        }
      })

      let response: Awaited<ReturnType<Page['goto']>>
      try {
        response = await page.goto(url, { waitUntil: 'domcontentloaded' })
      } catch (gotoError) {
        request.signal?.throwIfAborted()
        if (blockedNavigationError) {
          return {
            url,
            status: 0,
            retryAfter: null,
            errorMessage: blockedNavigationError.message,
            nonRetryable: true
          }
        }
        if (outOfScopeNavigationUrl) {
          return {
            url: safeNormalizeOrRaw(outOfScopeNavigationUrl),
            status: 0,
            retryAfter: null,
            nonRetryable: true
          }
        }
        throw gotoError
      }

      const status = response?.status() ?? 0
      if (status >= 200 && status < 300) {
        await waitForStableContent(() => page.evaluate(() => document.body?.innerText ?? ''), {
          isIdle: () => pending.size === 0,
          signal: request.signal
        })
      }
      request.signal?.throwIfAborted()
      const finalUrl = normalizeUrl(page.url() || url)
      return {
        url: finalUrl,
        status,
        retryAfter: (await response?.headerValue('retry-after')) ?? null,
        ...(status >= 200 && status < 300
          ? { page: parsePage(await page.content(), finalUrl) }
          : {})
      }
    } finally {
      request.signal?.removeEventListener('abort', abort)
      await page.close().catch(() => undefined)
    }
  }

  async close(): Promise<void> {
    const pendingPool = this.poolPromise
    this.poolPromise = undefined
    const pool = await pendingPool?.catch(() => undefined)
    await pool?.destroy()
  }
}

function safeHostname(input: string): string | undefined {
  try {
    return new URL(input).hostname
  } catch {
    return undefined
  }
}

function safeNormalizeOrRaw(input: string): string {
  try {
    return normalizeUrl(input)
  } catch {
    return input
  }
}
