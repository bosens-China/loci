import type { CrawlFailure, CrawlProgress } from '@loci/shared'
import type { HostAddressLookup } from './ssrf.js'

export type {
  CrawlFailure,
  CrawlFailureReason,
  CrawlNode,
  CrawlNodeStatus,
  CrawlProgress
} from '@loci/shared'

export interface PageRenderHints {
  hasScripts: boolean
  hasSpaRoot: boolean
  hasJsRequiredNoscript: boolean
  spaRootTextLength?: number
}

export interface ParsedPage {
  title: string
  description?: string
  language: string
  markdown: string
  links: string[]
  linkCandidates?: PageLinkCandidate[]
  iconUrl?: string
  renderHints?: PageRenderHints
}

export interface PageLinkCandidate {
  url: string
  title: string
  titleSource: 'link_text' | 'pathname'
}

export interface CrawledDocument {
  url: string
  title: string
  language: string
  markdown: string
  crawledAt: string
  fetchMode: 'http' | 'browser'
  relativePath?: string
}

export interface CrawledPage {
  url: string
  status: number
  retryAfter?: string | null
  page?: ParsedPage
  errorMessage?: string
  nonRetryable?: boolean
}

export interface CrawlDuplicate {
  url: string
  duplicateOf: string
}

export interface FetchOptions {
  timeoutMs?: number
  maxRetries?: number
  fetchImpl?: typeof fetch
  sleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>
  signal?: AbortSignal
  headers?: HeadersInit
  originHostname?: string
  lookup?: HostAddressLookup
}

/** 每页完成后的可恢复边界，包含排队和仍在处理的标准化 URL。 */
export interface CrawlCheckpoint {
  pendingUrls: string[]
}

export interface HttpCrawlOptions {
  firstUrl: string
  firstNodeId?: string
  hostname: string
  scopePath?: string
  includePaths?: string[] | null
  excludePathPattern?: string | null
  pageLimit: number
  initialUrls?: readonly string[]
  seedPage?: CrawledPage
  concurrency?: number
  fetch?: FetchOptions['fetchImpl']
  lookup?: HostAddressLookup
  sleep?: FetchOptions['sleep']
  maxRetries?: number
  signal?: AbortSignal
  waitIfPaused?: () => Promise<void>
  onCheckpoint?: (checkpoint: CrawlCheckpoint) => Promise<void> | void
  onDocument: (document: CrawledDocument) => Promise<void> | void
  onSnapshot?: (documents: CrawledDocument[]) => Promise<void> | void
  onDuplicate?: (duplicate: CrawlDuplicate) => Promise<void> | void
  onError?: (error: CrawlFailure & { missing?: boolean }) => Promise<void> | void
  onProgress?: (progress: CrawlProgress) => void
}
