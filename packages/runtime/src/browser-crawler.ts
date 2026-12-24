import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import type { Readable } from 'node:stream'
import {
  assertSafeTargetUrl,
  PooledBrowserCrawler,
  type CrawledPage,
  type RenderedPageRequest
} from '@loci/core'
import {
  BROWSER_READY_MARKER_FILE,
  isBrowserReady,
  readBrowserReadyMarker,
  readExecutableStat,
  removeBrowserReadyMarker,
  writeBrowserReadyMarker,
  type BrowserReadyMarker
} from './browser-ready-marker.js'

export {
  BROWSER_READY_MARKER_FILE,
  isBrowserReady,
  readBrowserReadyMarker,
  readExecutableStat,
  removeBrowserReadyMarker,
  writeBrowserReadyMarker,
  type BrowserReadyMarker
}

type PlaywrightModule = typeof import('playwright-core')
type Browser = Awaited<ReturnType<PlaywrightModule['chromium']['launch']>>
type PlaywrightRegistryBundle = {
  registry: {
    registryDirectory?: string
    registry: {
      findExecutable(name: string): { executablePath(): string } | undefined
    }
  }
}
export type BrowserInstallPrompt = (install: () => Promise<void>) => Promise<void>

export interface BrowserCommandProgress {
  progress: number | null
  message: string
}

const require = createRequire(import.meta.url)
const HEADLESS_SHELL = 'chromium-headless-shell'

/** 本地运行时统一使用 Playwright 执行浏览器抓取。 */
export class LocalBrowserCrawler {
  private crawler: PooledBrowserCrawler | undefined
  private closePromise: Promise<void> | undefined

  constructor(
    private readonly browsersPath: string,
    private readonly installBrowser?: (signal?: AbortSignal) => Promise<void>
  ) {}

  async fetchPage(url: string, request: RenderedPageRequest = {}): Promise<CrawledPage> {
    request.signal?.throwIfAborted()
    if (this.closePromise) await this.closePromise
    if (!this.crawler) {
      configureBrowserPath(this.browsersPath)
      this.crawler = new PooledBrowserCrawler({
        executablePath: resolveHeadlessShellExecutable(this.browsersPath),
        guardRequest: async (targetUrl, navigation, pageRequest) => {
          await assertSafeTargetUrl(targetUrl, {
            originHostname: pageRequest.hostname,
            allowBrowserInlineScheme: !navigation
          })
        }
      })
    }
    return this.crawler.fetchPage(url, request)
  }

  async close(): Promise<void> {
    if (this.closePromise) return this.closePromise
    const crawler = this.crawler
    this.crawler = undefined
    this.closePromise = (crawler?.close() ?? Promise.resolve()).finally(() => {
      this.closePromise = undefined
    })
    return this.closePromise
  }

  async ensureInstalled(onMissing?: BrowserInstallPrompt, signal?: AbortSignal): Promise<void> {
    await ensureBrowserInstalled(this.browsersPath, onMissing, this.installBrowser, signal)
  }

  /** 只检查本地可执行文件与原子就绪标记，不启动 Chromium。 */
  isInstalled(): boolean {
    return browserInstallationStatus(this.browsersPath).installed
  }
}

export async function ensureBrowserInstalled(
  browsersPath: string,
  onMissing?: BrowserInstallPrompt,
  installBrowser?: (signal?: AbortSignal) => Promise<void>,
  signal?: AbortSignal
): Promise<void> {
  signal?.throwIfAborted()
  const installation = browserInstallationStatus(browsersPath)
  if (installation.installed) return
  const runInstall = async (): Promise<void> => {
    if (installBrowser) {
      await installBrowser(signal)
      return
    }
    await runBrowserCommand(browsersPath, 'install', undefined, signal)
    signal?.throwIfAborted()
    const checked = await browserStatus(browsersPath, { requireReadyMarker: false })
    signal?.throwIfAborted()
    if (!checked.launchable) throw new Error(checked.error ?? '浏览器安装后仍无法启动')
    writeBrowserReadyMarker(browsersPath, checked.executable, checked.playwrightVersion)
  }
  if (onMissing) await onMissing(runInstall)
  else await runInstall()
  if (!browserInstallationStatus(browsersPath).installed) {
    throw new Error('浏览器安装完成，但尚未通过就绪校验。')
  }
}

export async function browserStatus(
  browsersPath: string,
  options?: { requireReadyMarker?: boolean }
): Promise<{
  installed: boolean
  executable: string
  launchable: boolean
  chromiumVersion: string | null
  playwrightVersion: string
  error: string | null
}> {
  configureBrowserPath(browsersPath)
  const executable = resolveHeadlessShellExecutable(browsersPath)
  const playwrightVersion = resolvePlaywrightVersion()
  const requireReadyMarker = options?.requireReadyMarker ?? true
  const installed = requireReadyMarker
    ? isBrowserReady(browsersPath, executable, playwrightVersion)
    : readExecutableStat(executable) !== null
  if (!installed) {
    return {
      installed,
      executable,
      launchable: false,
      chromiumVersion: null,
      playwrightVersion,
      error: null
    }
  }
  try {
    const browser = await launchHeadlessShell(executable)
    const chromiumVersion = browser.version()
    await browser.close()
    return {
      installed,
      executable,
      launchable: true,
      chromiumVersion,
      playwrightVersion,
      error: null
    }
  } catch (error) {
    return {
      installed,
      executable,
      launchable: false,
      chromiumVersion: null,
      playwrightVersion,
      error: error instanceof Error ? error.message : '浏览器启动失败'
    }
  }
}

export function browserInstallationStatus(browsersPath: string): {
  installed: boolean
  executable: string
  playwrightVersion: string
} {
  configureBrowserPath(browsersPath)
  const executable = resolveHeadlessShellExecutable(browsersPath)
  const playwrightVersion = resolvePlaywrightVersion()
  return {
    installed: isBrowserReady(browsersPath, executable, playwrightVersion),
    executable,
    playwrightVersion
  }
}

export async function runBrowserCommand(
  browsersPath: string,
  command: 'install' | 'uninstall',
  onProgress?: (progress: BrowserCommandProgress) => void,
  signal?: AbortSignal
): Promise<void> {
  signal?.throwIfAborted()
  mkdirSync(browsersPath, { recursive: true })
  const packageFile = require.resolve('playwright-core/package.json')
  const cliFile = join(dirname(packageFile), 'cli.js')
  const args = command === 'install' ? ['install', 'chromium', '--only-shell'] : ['uninstall']
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [cliFile, ...args], {
      stdio: onProgress ? ['ignore', 'pipe', 'pipe'] : 'inherit',
      env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: browsersPath },
      windowsHide: true
    })
    let aborted = false
    let killTimer: NodeJS.Timeout | undefined
    const cleanup = () => {
      if (killTimer) clearTimeout(killTimer)
      signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      aborted = true
      child.kill('SIGTERM')
      killTimer = setTimeout(() => child.kill('SIGKILL'), 2_000)
      killTimer.unref()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    if (onProgress) {
      collectBrowserCommandOutput(child.stdout, onProgress)
      collectBrowserCommandOutput(child.stderr, onProgress)
    }
    child.once('error', (error) => {
      cleanup()
      reject(error)
    })
    child.once('exit', (code) => {
      cleanup()
      if (aborted) {
        reject(signal?.reason ?? new Error('浏览器操作已取消'))
        return
      }
      if (code === 0) resolve()
      else reject(new Error(`浏览器${command === 'install' ? '安装' : '卸载'}失败`))
    })
  })
}

export function parseBrowserCommandProgress(line: string): BrowserCommandProgress {
  const percentage = /\|\s+(\d{1,3})% of\s+(.+)$/u.exec(line.trim())
  if (percentage) {
    return {
      progress: Math.min(100, Number(percentage[1])),
      message: `正在下载 Chromium headless shell（${percentage[2]}）`
    }
  }
  if (line.includes('Downloading '))
    return { progress: 0, message: '正在下载 Chromium headless shell' }
  if (line.includes('downloaded to '))
    return { progress: 100, message: '下载完成，正在整理安装文件' }
  return { progress: null, message: line.trim() }
}

function collectBrowserCommandOutput(
  stream: Readable | null,
  onProgress: (progress: BrowserCommandProgress) => void
): void {
  if (!stream) return
  let pending = ''
  stream.setEncoding('utf8')
  stream.on('data', (chunk: string) => {
    pending += chunk
    const lines = pending.split(/[\r\n]+/u)
    pending = lines.pop() ?? ''
    for (const line of lines) if (line.trim()) onProgress(parseBrowserCommandProgress(line))
  })
  stream.on('end', () => {
    if (pending.trim()) onProgress(parseBrowserCommandProgress(pending))
  })
}

function configureBrowserPath(path: string): void {
  process.env.PLAYWRIGHT_BROWSERS_PATH = path
}

function resolvePlaywrightVersion(): string {
  const packageFile = require.resolve('playwright-core/package.json')
  const packageInfo = require(packageFile) as { version?: unknown }
  return typeof packageInfo.version === 'string' ? packageInfo.version : 'unknown'
}

/** 使用 Playwright 自身的版本与平台映射解析受管 headless shell，避免模块级缓存串用旧目录。 */
function resolveHeadlessShellExecutable(browsersPath: string): string {
  configureBrowserPath(browsersPath)
  const bundle = require('playwright-core/lib/coreBundle') as PlaywrightRegistryBundle
  const executable = bundle.registry.registry.findExecutable(HEADLESS_SHELL)?.executablePath()
  if (!executable) throw new Error('当前平台不支持 Chromium headless shell。')
  const registryRoot = bundle.registry.registryDirectory
  if (!registryRoot) return executable
  const relativeExecutable = relative(registryRoot, executable)
  return relativeExecutable && !relativeExecutable.startsWith('..')
    ? join(resolve(browsersPath), relativeExecutable)
    : executable
}

async function launchHeadlessShell(executablePath: string): Promise<Browser> {
  const { chromium } = await import('playwright-core')
  return chromium.launch({ headless: true, executablePath })
}
