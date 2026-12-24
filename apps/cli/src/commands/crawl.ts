import { getHostname, isUrlInScope, normalizeUrl } from '@loci/core'
import { CrawlCancelledError, SourceContentRemovalRequired } from '@loci/runtime'
import {
  DEFAULT_LIBRARY_VERSION,
  getSourcePatchContentRemovalRisk,
  isGithubRepositoryUrl,
  normalizeScopePath,
  type CrawlProgress,
  type DocumentSource
} from '@loci/shared'
import type { Command } from 'commander'
import {
  isJsonOutput,
  jsonOption,
  output,
  withCancellation,
  withRuntime,
  type OutputOptions
} from '../command-runtime.js'
import { cancelCrawl, launchCrawl, type CrawlTarget } from '../crawl-process.js'
import { CliError, errorMessage } from '../errors.js'
import { library } from '../resources.js'
import type { CliRuntime } from '../runtime.js'
import { confirmWrite } from '../ui.js'
import {
  addCrawlOptions,
  assertNoPagesSelectConflict,
  assertValidHttpUrl,
  buildSourcePatch,
  type CrawlOptions
} from './crawl-options.js'

interface CrawlRequest extends CrawlTarget {
  source: DocumentSource
}

/** 将 OpenAPI hash 深链路径解码为可读文本，避免终端进度充斥百分号编码。 */
function formatProgressUrl(rawUrl: string): string {
  const marker = '#loci-openapi='
  const index = rawUrl.indexOf(marker)
  if (index === -1) return rawUrl
  try {
    return `${rawUrl.slice(0, index + marker.length)}${decodeURIComponent(rawUrl.slice(index + marker.length))}`
  } catch {
    return rawUrl
  }
}

function assertRequestExecutable({ source, pages }: CrawlRequest): void {
  if (pages && source.kind !== 'web') {
    throw new CliError('指定页面抓取仅支持本地网页文档源', 2)
  }
}

async function execute(
  runtime: CliRuntime,
  requests: CrawlRequest[],
  opts: CrawlOptions,
  command: Command,
  signal: AbortSignal
) {
  const json = isJsonOutput(command)
  const changes = await buildSourcePatch(opts)
  if (requests.length === 1) {
    assertRequestExecutable(requests[0]!)
    for (const url of requests[0]!.pages ?? []) assertValidHttpUrl(url)
  }
  const needsConfirmation = opts.yes
    ? []
    : requests.filter(
        ({ source, pages }) =>
          !(pages && source.kind !== 'web') && getSourcePatchContentRemovalRisk(source, changes)
      )
  if (needsConfirmation.length)
    await confirmWrite(
      `更改「${needsConfirmation.map(({ source }) => source.name).join('、')}」的收录范围、白名单或排除规则可能清理旧正文和指定页面，是否继续？`,
      opts.yes,
      json
    )
  const confirmed = new Set(needsConfirmation.map(({ source }) => source.id))
  const allowed = (source: DocumentSource) => opts.yes === true || confirmed.has(source.id)
  if (!opts.wait) {
    const rows = await Promise.allSettled(
      requests.map(async (req) => {
        const { source, ...target } = req
        signal.throwIfAborted()
        assertRequestExecutable(req)
        for (const url of target.pages ?? []) assertValidHttpUrl(url)
        const { id: libraryId, name } = runtime.patchSource(source.id, changes, allowed(source))
        const started = await launchCrawl(runtime, libraryId, target)
        return {
          libraryId,
          name,
          status: 'running',
          ...started,
          statusCommand: `loci status ${libraryId}`,
          cancelCommand: `loci cancel ${libraryId}`
        }
      })
    )
    const results = rows.map((row, index) => {
      if (row.status === 'fulfilled') return row.value
      if (rows.length === 1) throw row.reason
      process.exitCode = 1
      return {
        libraryId: requests[index]!.source.id,
        name: requests[index]!.source.name,
        status: 'failed',
        error: errorMessage(row.reason)
      }
    })
    output(command, results, (items) =>
      items
        .map((r) =>
          'statusCommand' in r
            ? `${r.name}  ${r.reused ? '复用进行中的抓取' : '抓取已启动'}  ${r.statusCommand}  ${r.cancelCommand}`
            : `${r.name}  ${r.error}`
        )
        .join('\n')
    )
    return
  }
  const results = await Promise.all(
    requests.map(async (req) => {
      const { source, pages, additionalUrls } = req
      let latest: CrawlProgress | undefined
      let displayName = source.name
      const previousFailures = new Map<string, string>()
      const refreshName = () => {
        const latestName = runtime.database.getSource(source.id)?.name
        if (latestName) displayName = latestName
        return displayName
      }
      function progress(p: CrawlProgress) {
        for (const f of p.failures ?? []) previousFailures.set(f.url, f.message)
        if (!json && (latest?.processed !== p.processed || latest?.node?.url !== p.node?.url)) {
          const urlText = p.node?.url ? formatProgressUrl(p.node.url) : ''
          process.stderr.write(`${refreshName()}  ${p.processed}/${p.queued}  ${urlText}\n`)
        }
        latest = p
      }
      try {
        signal.throwIfAborted()
        assertRequestExecutable(req)
        for (const url of pages ?? []) assertValidHttpUrl(url)
        runtime.patchSource(source.id, changes, allowed(source))
        let done: CrawlProgress
        if (pages) {
          const result = await runtime.fetchPages(source.id, pages, undefined, signal, progress)
          for (const item of result.items) {
            if (item.status === 'failed' || item.status === 'missing')
              previousFailures.set(item.url, item.message ?? item.status)
          }
          done = result.progress
        } else
          done = await runtime.crawlSource(source.id, progress, undefined, signal, additionalUrls)
        for (const f of done.failures ?? []) previousFailures.set(f.url, f.message)
        const status = done.failed
          ? done.succeeded
            ? 'completed_with_errors'
            : 'failed'
          : 'completed'
        return {
          libraryId: source.id,
          name: refreshName(),
          status,
          succeeded: done.succeeded,
          failed: done.failed,
          ...(done.failed && {
            failures: Array.from(previousFailures, ([url, reason]) => ({ url, reason }))
          })
        }
      } catch (error) {
        return {
          libraryId: source.id,
          name: refreshName(),
          status: signal.aborted || error instanceof CrawlCancelledError ? 'cancelled' : 'failed',
          succeeded: latest?.succeeded ?? 0,
          failed: latest?.failed ?? 0,
          error: errorMessage(error),
          ...(previousFailures.size && {
            failures: Array.from(previousFailures, ([url, reason]) => ({ url, reason }))
          })
        }
      }
    })
  )
  if (signal.aborted || results.some((r) => r.status === 'cancelled')) process.exitCode = 130
  else if (results.some((r) => r.status !== 'completed')) process.exitCode = 1
  if (!json) {
    for (const r of results) {
      if ('error' in r) process.stderr.write(`${r.name}  ${r.error}\n`)
      for (const failure of r.failures ?? [])
        process.stderr.write(`${formatProgressUrl(failure.url)}  ${failure.reason}\n`)
    }
  }
  output(command, results, (rows) =>
    rows
      .map((r) => `${r.name}  ${r.status}  成功 ${r.succeeded} 页，失败 ${r.failed} 页`)
      .join('\n')
  )
}

/** 在候选网页文档源中查找覆盖指定 URL 的库，按 `scopePath` 最深优先。 */
function findCoveringWebSource(
  sources: readonly DocumentSource[],
  url: string,
  version?: string
): DocumentSource | undefined {
  let best: DocumentSource | undefined
  let bestLength = -1
  for (const source of sources) {
    if (source.kind !== 'web') continue
    if (version !== undefined && source.version !== version) continue
    try {
      if (!isUrlInScope(url, getHostname(source.url), source.scopePath)) continue
    } catch {
      continue
    }
    const depth = normalizeScopePath(source.scopePath).length
    if (depth > bestLength) {
      best = source
      bestLength = depth
    }
  }
  return best
}

/** 使用运行时的来源身份去重；指定页面（含 OpenAPI hash 深链）保留原始 fragment 透传。 */
export function registerCrawlCommands(program: Command): void {
  addCrawlOptions(program.command('fetch <urls...>').description('自动识别并抓取文档库'))
    .option('--pages', '仅抓取给定页面或 OpenAPI hash 深链')
    .option('--to <library>', '精确抓取到已有库')
    .action(
      async (
        urls: string[],
        opts: CrawlOptions & { pages?: boolean; to?: string },
        command: Command
      ) => {
        const json = isJsonOutput(command)
        await withCancellation(async (signal) => {
          assertNoPagesSelectConflict(Boolean(opts.pages), opts)
          const changes = await buildSourcePatch(opts)
          if (opts.pages) {
            for (const url of urls) {
              assertValidHttpUrl(url)
              if (opts.to === undefined && isGithubRepositoryUrl(url)) {
                throw new CliError('指定页面抓取仅支持本地网页文档源', 2)
              }
            }
          }
          await withRuntime(async (runtime) => {
            if (opts.to !== undefined)
              return execute(
                runtime,
                [{ source: library(runtime, opts.to), pages: urls }],
                opts,
                command,
                signal
              )
            const grouped = new Map<string, CrawlRequest>()
            const targetVersion = changes.version ?? DEFAULT_LIBRARY_VERSION
            const existingLibraries = opts.pages ? runtime.listLibraries() : []
            for (const url of urls) {
              assertValidHttpUrl(url)
              const normalizedUrl = normalizeUrl(url)
              const isGithub = isGithubRepositoryUrl(url)
              let source: DocumentSource | undefined
              if (!isGithub) {
                const groupedSources = [...grouped.values()].map((item) => item.source)
                source = opts.pages
                  ? findCoveringWebSource(
                      [...existingLibraries, ...groupedSources],
                      normalizedUrl,
                      targetVersion
                    )
                  : findCoveringWebSource(groupedSources, normalizedUrl)
              }
              if (!source) {
                const input = { url, ...changes }
                source = await createCrawlSource(runtime, input, opts.yes, json)
              }
              const request: CrawlRequest = grouped.get(source.id) ?? {
                source,
                pages: opts.pages ? [] : undefined
              }
              if (request.pages) request.pages.push(url)
              else if (source.kind === 'web' && normalizedUrl !== normalizeUrl(source.url)) {
                request.additionalUrls ??= []
                if (!request.additionalUrls.includes(normalizedUrl)) {
                  request.additionalUrls.push(normalizedUrl)
                }
              }
              grouped.set(source.id, request)
            }
            await execute(runtime, [...grouped.values()], opts, command, signal)
          })
        })
      }
    )
  addCrawlOptions(
    program.command('update [libraries...]').description('更新指定文档库及收录配置'),
    'update'
  )
    .option('--all', '更新全部文档库')
    .option('--pages <urls...>', '精确刷新指定页面或 OpenAPI hash 深链')
    .action(
      async (
        refs: string[],
        opts: CrawlOptions & { all?: boolean; pages?: string[] },
        command: Command
      ) => {
        if (Boolean(refs.length) === Boolean(opts.all))
          throw new CliError(
            '请指定一个或多个文档库，或单独使用 --all；可用 loci list 查看已有文档库',
            2
          )
        assertNoPagesSelectConflict(Boolean(opts.pages?.length), opts)
        await withCancellation((signal) =>
          withRuntime(async (r) => {
            const sources = opts.all ? r.listLibraries() : refs.map((ref) => library(r, ref))
            const unique = new Map(sources.map((source) => [source.id, source]))
            await execute(
              r,
              [...unique.values()].map((source) => ({ source, pages: opts.pages })),
              opts,
              command,
              signal
            )
          })
        )
      }
    )
  jsonOption(
    program.command('cancel <library>').description('取消指定文档库正在执行的抓取')
  ).action(async (ref: string, opts: OutputOptions) => {
    const result = await withRuntime((r) => cancelCrawl(r, library(r, ref).id))
    output(
      opts,
      result,
      (r) => `${r.libraryId}  ${r.cancelled ? '抓取已取消' : '当前无进行中的抓取'}  ${r.status}`
    )
  })
  jsonOption(
    program.command('status [library]').description('查看当前进度和最近的抓取结果')
  ).action(async (ref: string | undefined, opts: OutputOptions) => {
    const result = await withRuntime((r) =>
      ref === undefined ? r.listLibraryCrawlStatuses() : r.getLibraryCrawlStatus(library(r, ref).id)
    )
    output(
      opts,
      result,
      (value) =>
        (Array.isArray(value) ? value : value ? [value] : [])
          .map((s) =>
            [
              `${s.libraryId}  ${s.status}  ${s.progress.processed}/${s.progress.discovered}  成功 ${s.progress.succeeded} 页，失败 ${s.progress.failed} 页`,
              s.progress.currentUrl,
              [s.startedAt, s.finishedAt].filter(Boolean).join(' → '),
              s.error,
              ...(s.failures ?? []).map((failure) => `${failure.url}  ${failure.message}`)
            ]
              .filter(Boolean)
              .join('\n')
          )
          .join('\n') || '暂无抓取记录'
    )
  })
}

async function createCrawlSource(
  runtime: CliRuntime,
  input: Parameters<CliRuntime['createSource']>[0],
  yes?: boolean,
  json?: boolean
): Promise<DocumentSource> {
  try {
    return runtime.createSource(input, yes === true)
  } catch (error) {
    if (!(error instanceof SourceContentRemovalRequired)) throw error
    await confirmWrite(`${error.message}，是否继续？`, yes, json)
    return runtime.createSource(input, true)
  }
}
