import { fromMarkdown } from 'mdast-util-from-markdown'
import { frontmatterFromMarkdown } from 'mdast-util-frontmatter'
import { frontmatter } from 'micromark-extension-frontmatter'
import { cleanAutoSourceTitle, decodePathname, deriveUrlPathTitle } from '@loci/shared'
import { throwIfAborted } from './abort.js'
import {
  DEFAULT_TEXT_BODY_LIMIT_BYTES,
  NonRetryableBodyError,
  readBoundedText
} from './http-body.js'
import { fetchWithRetry } from './retry.js'
import { SsrfBlockedError } from './ssrf.js'
import { normalizeUrl, parsePage, runCrawlQueue } from './crawl.js'
import { isUrlInScope } from './scope.js'
import type { CrawledPage, CrawlProgress, FetchOptions, HttpCrawlOptions } from './types.js'

export interface LlmsEntry {
  title: string
  url: string
}

export interface LlmsDiscoveryResult {
  entries: LlmsEntry[]
  title?: string
}

const AGGREGATE_LLMS_FILE_PATTERN = /(?:^|\/)llms-(?:full|small|ctx)\.txt$/iu

type LlmsFetchOptions = Pick<FetchOptions, 'fetchImpl' | 'signal' | 'originHostname' | 'lookup'>

interface MarkdownNode {
  type: string
  value?: unknown
  url?: unknown
  children?: unknown
}

function markdownNode(input: unknown): MarkdownNode | undefined {
  if (!input || typeof input !== 'object' || !('type' in input)) return undefined
  const type = Reflect.get(input, 'type')
  return typeof type === 'string' ? (input as MarkdownNode) : undefined
}

function nodeText(input: unknown): string {
  const node = markdownNode(input)
  if (!node) return ''
  if (typeof node.value === 'string') return node.value
  if (!Array.isArray(node.children)) return ''
  return node.children.map(nodeText).join('')
}

/** 按 Markdown 语义提取列表项里的链接，忽略说明正文中的普通链接。 */
export function parseLlmsTxt(
  markdown: string,
  baseUrl: string,
  hostname: string,
  scopePath = '/',
  limit = Number.POSITIVE_INFINITY
): LlmsEntry[] {
  const entries: LlmsEntry[] = []
  const seen = new Set<string>()

  const visit = (input: unknown, insideListItem = false): void => {
    const node = markdownNode(input)
    if (!node || entries.length >= limit) return
    const isListItem = insideListItem || node.type === 'listItem'
    if (node.type === 'link' && isListItem && typeof node.url === 'string') {
      try {
        const url = normalizeUrl(new URL(node.url, baseUrl).toString())
        const pathname = decodePathname(new URL(url).pathname)
        if (AGGREGATE_LLMS_FILE_PATTERN.test(pathname)) return
        if (isUrlInScope(url, hostname, scopePath) && !seen.has(url)) {
          entries.push({ title: nodeText(node).trim() || new URL(url).pathname, url })
          seen.add(url)
        }
      } catch {
        // 单个无效链接不影响其余清单。
      }
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) visit(child, isListItem)
    }
  }

  visit(fromMarkdown(markdown))
  return entries
}

/** 提取 llms.txt 首个标题作为文档源候选名称，并做轻量噪音清洗。 */
export function extractLlmsManifestTitle(markdown: string): string | undefined {
  try {
    const tree = fromMarkdown(markdown)
    const h1 = tree.children.find((node) => node.type === 'heading' && node.depth === 1)
    const raw = nodeText(h1).trim()
    const cleaned = raw ? cleanAutoSourceTitle(raw) : ''
    return cleaned || undefined
  } catch {
    return undefined
  }
}

/** 探测站点级（及子路径）llms.txt，同时返回清单条目与首行 H1 标题。 */
export async function discoverLlmsManifest(
  firstUrl: string,
  hostname: string,
  scopePath: string,
  pageLimit: number,
  options: LlmsFetchOptions = {}
): Promise<LlmsDiscoveryResult> {
  try {
    const fetchOptions: LlmsFetchOptions = { ...options, originHostname: hostname }
    const candidates = [new URL('/llms.txt', firstUrl).toString()]
    if (scopePath && scopePath !== '/') {
      const normalizedScope = scopePath.replace(/\/+$/u, '')
      const scopedUrl = new URL(`${normalizedScope}/llms.txt`, firstUrl).toString()
      if (!candidates.includes(scopedUrl)) candidates.push(scopedUrl)
    }
    for (const llmsUrl of candidates) {
      const manifest = await readLlmsManifest(llmsUrl, fetchOptions)
      if (!manifest) continue
      const entries = parseLlmsTxt(
        manifest.text,
        manifest.manifestUrl,
        hostname,
        scopePath,
        pageLimit
      )
      const expanded = await expandLlmsManifests(
        entries,
        hostname,
        scopePath,
        pageLimit,
        fetchOptions,
        {
          depth: 0,
          visited: new Set([manifest.manifestUrl])
        }
      )
      if (expanded.length) {
        const title = extractLlmsManifestTitle(manifest.text)
        return { entries: expanded, ...(title ? { title } : {}) }
      }
    }
    return { entries: [] }
  } catch (error) {
    throwIfAborted(options.signal)
    if (error instanceof SsrfBlockedError) throw error
    return { entries: [] }
  }
}

export async function discoverLlmsEntries(
  firstUrl: string,
  hostname: string,
  scopePath: string,
  pageLimit: number,
  options: LlmsFetchOptions = {}
): Promise<LlmsEntry[]> {
  const result = await discoverLlmsManifest(firstUrl, hostname, scopePath, pageLimit, options)
  return result.entries
}

interface ManifestExpansionState {
  depth: number
  visited: Set<string>
}

/** 展开站点级 llms.txt 指向的库级清单，避免把清单本身误存成正文。 */
async function expandLlmsManifests(
  entries: readonly LlmsEntry[],
  hostname: string,
  scopePath: string,
  limit: number,
  options: LlmsFetchOptions,
  state: ManifestExpansionState
): Promise<LlmsEntry[]> {
  const expanded: LlmsEntry[] = []
  for (const entry of entries) {
    throwIfAborted(options.signal)
    if (expanded.length >= limit) break
    if (!isLlmsManifest(entry.url) || state.depth >= 3 || state.visited.has(entry.url)) {
      if (!state.visited.has(entry.url)) expanded.push(entry)
      continue
    }

    state.visited.add(entry.url)
    try {
      const manifest = await readLlmsManifest(entry.url, options)
      if (!manifest) {
        expanded.push(entry)
        continue
      }
      state.visited.add(manifest.manifestUrl)
      const nestedEntries = parseLlmsTxt(
        manifest.text,
        manifest.manifestUrl,
        hostname,
        scopePath,
        Number.POSITIVE_INFINITY
      )
      if (!nestedEntries.length) {
        expanded.push(entry)
        continue
      }
      expanded.push(
        ...(await expandLlmsManifests(
          nestedEntries,
          hostname,
          scopePath,
          limit - expanded.length,
          options,
          { depth: state.depth + 1, visited: state.visited }
        ))
      )
    } catch (error) {
      throwIfAborted(options.signal)
      if (error instanceof SsrfBlockedError) throw error
      expanded.push(entry)
    }
  }
  return expanded.slice(0, limit)
}

/** 拦截 SPA History fallback 返回的 HTML 软 404，防止误判为有效 llms.txt。 */
async function readLlmsManifest(
  url: string,
  options: LlmsFetchOptions
): Promise<{ manifestUrl: string; text: string } | undefined> {
  const response = await fetchLlmsFile(url, options)
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    return undefined
  }
  const contentType = response.headers.get('content-type')?.toLowerCase() ?? ''
  if (contentType.includes('text/html') || contentType.includes('application/xhtml+xml')) {
    await response.body?.cancel().catch(() => undefined)
    return undefined
  }
  const text = await readBoundedText(response, {
    kind: 'markdown',
    maxBytes: DEFAULT_TEXT_BODY_LIMIT_BYTES,
    signal: options.signal
  })
  if (looksLikeHtmlDocument(text)) return undefined
  return { manifestUrl: normalizeUrl(response.url || url), text }
}

function looksLikeHtmlDocument(body: string): boolean {
  return /^\s*<!?(?:doctype|html)\b/iu.test(body)
}

function isLlmsManifest(input: string): boolean {
  return new URL(input).pathname.endsWith('/llms.txt')
}

function normalizeMarkdown(markdown: string): string {
  return markdown
    .replace(/^\uFEFF/u, '')
    .replace(/\r\n?/gu, '\n')
    .trim()
}

/** 清单占位标题不能遮蔽正文中已经存在的可读标题。 */
function resolveMarkdownTitle(entry: LlmsEntry, markdown: string): string {
  if (!/^(?:untitled|无标题)$/iu.test(entry.title.trim())) return entry.title
  return firstMarkdownHeading(markdown) ?? deriveUrlPathTitle(entry.url, true)
}

function firstMarkdownHeading(markdown: string): string | undefined {
  try {
    const matters: Array<'yaml' | 'toml'> = ['yaml', 'toml']
    const tree = fromMarkdown(markdown, {
      extensions: [frontmatter(matters)],
      mdastExtensions: [frontmatterFromMarkdown(matters)]
    })
    const heading = tree.children.find((node) => node.type === 'heading')
    const title = nodeText(heading).trim()
    return title || undefined
  } catch {
    return undefined
  }
}

/** 清单探测只请求一次；页面重试由共享 Crawlee 执行器管理。 */
function fetchLlmsFile(url: string, options: LlmsFetchOptions): Promise<Response> {
  throwIfAborted(options.signal)
  return fetchWithRetry(url, { ...options, maxRetries: 0 })
}

export async function fetchMarkdownPage(
  entry: LlmsEntry,
  options: LlmsFetchOptions = {}
): Promise<CrawledPage> {
  const response = await fetchLlmsFile(entry.url, options)
  throwIfAborted(options.signal)
  const url = normalizeUrl(response.url || entry.url)
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    return { url, status: response.status, retryAfter: response.headers.get('retry-after') }
  }
  let body: string
  try {
    body = await readBoundedText(response, {
      kind: 'markdown',
      maxBytes: DEFAULT_TEXT_BODY_LIMIT_BYTES,
      signal: options.signal
    })
  } catch (error) {
    throwIfAborted(options.signal)
    if (error instanceof NonRetryableBodyError) {
      return { url, status: response.status, errorMessage: error.message, nonRetryable: true }
    }
    throw error
  }
  const markdown = normalizeMarkdown(body)
  const contentType = response.headers.get('content-type')?.toLowerCase() ?? ''
  if (contentType.includes('text/html') && looksLikeHtmlDocument(body)) {
    return { url, status: response.status, page: parsePage(body, url) }
  }
  return {
    url,
    status: response.status,
    page: {
      title: resolveMarkdownTitle(entry, markdown),
      language: 'und',
      markdown,
      links: []
    }
  }
}

/** llms.txt 是权威清单；只抓取清单中的条目，不跟随 HTML 内链，并清理已从清单移除的旧文档。 */
export async function crawlLlmsSource(
  options: HttpCrawlOptions,
  entries: readonly LlmsEntry[]
): Promise<CrawlProgress> {
  const candidateEntries = entries.slice(0, options.pageLimit + 1)
  const first = candidateEntries[0]
  if (!first) throw new Error('llms.txt 没有可收录的页面')
  const selectedEntries = candidateEntries.slice(0, options.pageLimit)
  const entryByUrl = new Map(selectedEntries.map((entry) => [entry.url, entry]))
  const activeUrls = new Set(selectedEntries.map((entry) => normalizeUrl(entry.url)))

  const progress = await runCrawlQueue({
    ...options,
    concurrency: options.concurrency ?? 9,
    firstUrl: first.url,
    firstNodeId: options.firstNodeId ?? options.firstUrl,
    initialUrls: [],
    fetchMode: 'http',
    followPageLinks: false,
    sitemapUrls: candidateEntries.slice(1).map((entry) => entry.url),
    onDocument: async (document) => {
      activeUrls.add(normalizeUrl(document.url))
      await options.onDocument(document)
    },
    fetchPage: (url) =>
      fetchMarkdownPage(entryByUrl.get(url) ?? { title: new URL(url).pathname, url }, {
        fetchImpl: options.fetch,
        lookup: options.lookup,
        originHostname: options.hostname,
        signal: options.signal
      })
  })

  for (const previousUrl of options.initialUrls ?? []) {
    try {
      const normalized = normalizeUrl(previousUrl)
      if (!activeUrls.has(normalized)) {
        await options.onDuplicate?.({ url: normalized, duplicateOf: first.url })
      }
    } catch {
      // 忽略无法规范化的历史地址（例如旧版 OpenAPI 锚点）。
    }
  }

  return entries.length > options.pageLimit && !progress.limitReached
    ? { ...progress, limitReached: true }
    : progress
}
