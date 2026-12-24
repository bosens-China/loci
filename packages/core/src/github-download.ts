import { open, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Buffer } from 'node:buffer'
import type { GithubRepository } from '@loci/shared'
import { throwIfAborted } from './abort.js'
import { formatGithubBytes, GithubLimitError } from './github-limits.js'

const githubConnectTimeoutMs = 30_000
const githubIdleTimeoutMs = 60_000

export interface GithubRepositoryMetadata {
  name?: string
  description?: string
  defaultBranch: string
  revision: string
}

export interface GithubRepositoryTree {
  markdownPaths: string[]
  truncated: boolean
}

export interface DownloadedGithubArchive {
  path: string
  cleanup: () => Promise<void>
}

export async function readGithubRepositoryMetadata(
  repository: GithubRepository,
  fetchImpl: typeof fetch,
  signal?: AbortSignal
): Promise<GithubRepositoryMetadata> {
  const owner = encodeURIComponent(repository.owner)
  const repo = encodeURIComponent(repository.repo)
  const info = await requestGithubJson(
    `https://api.github.com/repos/${owner}/${repo}`,
    fetchImpl,
    signal
  )
  if (!isRecord(info) || info.private === true || typeof info.default_branch !== 'string') {
    throw new Error('只支持无需登录即可读取的公开 GitHub 仓库')
  }
  const defaultBranch = info.default_branch
  const branch = await requestGithubJson(
    `https://api.github.com/repos/${owner}/${repo}/branches/${encodeURIComponent(defaultBranch)}`,
    fetchImpl,
    signal
  )
  if (!isRecord(branch) || !isRecord(branch.commit) || typeof branch.commit.sha !== 'string') {
    throw new Error('无法解析 GitHub 默认分支的当前提交')
  }
  const name = typeof info.name === 'string' && info.name.trim() ? info.name.trim() : undefined
  const description =
    typeof info.description === 'string' && info.description.trim()
      ? info.description.trim()
      : undefined
  return {
    ...(name ? { name } : {}),
    ...(description ? { description } : {}),
    defaultBranch,
    revision: branch.commit.sha
  }
}

/** 读取仓库指定提交的递归文件树并筛选 Markdown/MDX 路径；接口不可用时返回 null 以便安全降级。 */
export async function readGithubRepositoryTree(
  repository: GithubRepository,
  revision: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal
): Promise<GithubRepositoryTree | null> {
  throwIfAborted(signal)
  const owner = encodeURIComponent(repository.owner)
  const repo = encodeURIComponent(repository.repo)
  const url = `https://api.github.com/repos/${owner}/${repo}/git/trees/${encodeURIComponent(revision)}?recursive=1`
  const timeout = AbortSignal.timeout(githubConnectTimeoutMs)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  const response = await fetchImpl(url, {
    signal: combined,
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Loci'
    }
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    return null
  }
  const payload: unknown = await response.json()
  if (!isRecord(payload) || !Array.isArray(payload.tree)) return null
  const markdownPaths: string[] = []
  for (const item of payload.tree) {
    if (!isRecord(item) || item.type !== 'blob' || typeof item.path !== 'string') continue
    const path = item.path.replace(/\\/g, '/').replace(/^\/+/u, '')
    if (!path || path.split('/').some((segment) => segment === '..')) continue
    if (/\.mdx?$/iu.test(path)) markdownPaths.push(path)
  }
  return {
    markdownPaths,
    truncated: payload.truncated === true
  }
}

export async function downloadGithubArchive(
  repository: GithubRepository,
  revision: string,
  limitBytes: number,
  fetchImpl: typeof fetch,
  signal?: AbortSignal
): Promise<DownloadedGithubArchive> {
  const directory = await mkdtemp(join(tmpdir(), 'loci-github-'))
  const archivePath = join(directory, 'repository.zip')
  try {
    await downloadToFile(repository, revision, archivePath, limitBytes, fetchImpl, signal)
  } catch (error) {
    await rm(directory, { recursive: true, force: true })
    throw error
  }
  return {
    path: archivePath,
    cleanup: () => rm(directory, { recursive: true, force: true })
  }
}

async function requestGithubJson(
  url: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal
): Promise<unknown> {
  const timeout = AbortSignal.timeout(githubConnectTimeoutMs)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  const response = await fetchImpl(url, {
    signal: combined,
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Loci'
    }
  })
  if (!response.ok) {
    if (response.status === 403 || response.status === 429) {
      const rateLimitError = await formatGithubRateLimitError(response)
      if (rateLimitError) throw new Error(rateLimitError)
    }
    const suffix =
      response.status === 404 ? '仓库不存在、不是公开仓库，或无权访问' : `HTTP ${response.status}`
    throw new Error(`读取 GitHub 仓库信息失败：${suffix}`)
  }
  return response.json()
}

/** 识别 GitHub 匿名 API 速率限制并返回附带恢复时间与替代方案的可操作错误文案。 */
async function formatGithubRateLimitError(response: Response): Promise<string | null> {
  let isRateLimited =
    response.status === 429 || response.headers.get('x-ratelimit-remaining') === '0'
  if (isRateLimited) {
    await response.body?.cancel().catch(() => undefined)
  } else {
    const bodyText = await response.text().catch(() => '')
    isRateLimited = bodyText.toLowerCase().includes('rate limit')
  }
  if (!isRateLimited) return null
  const resetHeader = response.headers.get('x-ratelimit-reset')
  const resetSeconds = resetHeader ? Number(resetHeader) : Number.NaN
  const retryAfterHeader = response.headers.get('retry-after')
  const retryAfterSeconds = retryAfterHeader ? Number(retryAfterHeader) : Number.NaN
  const resetDate =
    Number.isFinite(resetSeconds) && resetSeconds > 0
      ? new Date(resetSeconds * 1000)
      : Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
        ? new Date(Date.now() + retryAfterSeconds * 1000)
        : null
  const resetHint =
    resetDate && !Number.isNaN(resetDate.getTime())
      ? `，预计恢复时间 ${resetDate.toISOString()}`
      : ''
  return `读取 GitHub 仓库信息失败：GitHub 匿名 API 请求已触发速率限制（HTTP ${response.status}）${resetHint}，可稍后重试或改用项目官方文档站 URL`
}

async function downloadToFile(
  repository: GithubRepository,
  revision: string,
  archivePath: string,
  limitBytes: number,
  fetchImpl: typeof fetch,
  signal?: AbortSignal
): Promise<void> {
  throwIfAborted(signal)
  const owner = encodeURIComponent(repository.owner)
  const repo = encodeURIComponent(repository.repo)
  const url = `https://codeload.github.com/${owner}/${repo}/zip/${encodeURIComponent(revision)}`
  const controller = new AbortController()
  const combinedSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  const response = await fetchWithConnectTimeout(url, fetchImpl, { signal: combinedSignal })
  if (!response.ok || !response.body)
    throw new Error(`下载 GitHub ZIP 失败：HTTP ${response.status}`)
  const declaredLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(declaredLength) && declaredLength > limitBytes) {
    await response.body.cancel()
    throw archiveLimitError(revision, limitBytes)
  }

  const file = await open(archivePath, 'wx')
  let downloaded = 0
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  const resetIdleTimer = (): void => {
    clearTimeout(idleTimer)
    idleTimer = setTimeout(
      () => controller.abort(new Error('GitHub ZIP 下载连续 60 秒没有数据')),
      githubIdleTimeoutMs
    )
  }
  try {
    resetIdleTimer()
    const reader = response.body.getReader()
    while (true) {
      throwIfAborted(signal)
      const { done, value } = await reader.read()
      if (done) break
      resetIdleTimer()
      const buffer = Buffer.from(value)
      downloaded += buffer.byteLength
      if (downloaded > limitBytes) {
        controller.abort()
        throw archiveLimitError(revision, limitBytes)
      }
      await file.write(buffer)
    }
  } finally {
    clearTimeout(idleTimer)
    await file.close()
  }
}

function archiveLimitError(revision: string, limitBytes: number): GithubLimitError {
  return new GithubLimitError(
    `GitHub ZIP 下载超过 ${formatGithubBytes(limitBytes)} 上限`,
    revision,
    'archive',
    limitBytes
  )
}

/** 仅在建立连接并收到响应头前实施 30 秒超时，避免持续传输中的大体积 ZIP 被误中断。 */
async function fetchWithConnectTimeout(
  url: string,
  fetchImpl: typeof fetch,
  init: RequestInit
): Promise<Response> {
  const connectController = new AbortController()
  const timer = setTimeout(
    () => connectController.abort(new Error('连接 GitHub 下载服务超时')),
    githubConnectTimeoutMs
  )
  const signal = init.signal
    ? AbortSignal.any([init.signal, connectController.signal])
    : connectController.signal
  try {
    return await fetchImpl(url, { ...init, signal })
  } finally {
    clearTimeout(timer)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
