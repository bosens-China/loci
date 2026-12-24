import { inspectSource, type SourceInspection } from '@loci/runtime'
import type { Command } from 'commander'
import {
  jsonOption,
  natural,
  output,
  positive,
  withCancellation,
  type OutputOptions
} from '../command-runtime.js'
import { formatInspectRow, toInspectPayload } from './crawl-inspect-format.js'
import {
  addExcludeOptions,
  addSelectOptions,
  assertValidHttpUrl,
  resolveExcludePathPattern,
  resolveIncludePaths,
  type ExcludeOptions,
  type SelectOptions
} from './crawl-options.js'

export interface InspectCommandOptions extends OutputOptions, SelectOptions, ExcludeOptions {
  items?: boolean
  query?: string
  offset?: number
  limit?: number
}

export interface InspectRunResult {
  inspection: SourceInspection
  includePaths: string[] | null | undefined
}

/** 执行单 URL 只读探测，保留原始 `#fragment` 以识别 Knife4j/Swagger 深链。 */
export async function runInspect(
  rawUrl: string,
  opts: InspectCommandOptions,
  signal: AbortSignal
): Promise<InspectRunResult> {
  const url = assertValidHttpUrl(rawUrl)
  const includePaths = await resolveIncludePaths(opts)
  const excludePathPattern = resolveExcludePathPattern(opts)
  const inspection = await inspectSource({
    url,
    includePaths: includePaths ?? undefined,
    excludePathPattern: excludePathPattern ?? undefined,
    includeItems: Boolean(opts.items),
    query: opts.query,
    offset: opts.offset,
    limit: opts.limit,
    signal
  })
  return { inspection, includePaths }
}

/** 注册一等只读发现命令 `loci inspect <url>`，输出概览或分页候选条目。 */
export function registerInspectCommand(program: Command): void {
  addExcludeOptions(
    addSelectOptions(
      jsonOption(
        program
          .command('inspect <url>')
          .description('只读探测站点元信息、分组 / OpenAPI Tag 与候选条目清单')
      )
        .option('--items', '展开候选页面或接口条目清单')
        .option('--query <kw>', '按关键词过滤候选条目（配合 --items）')
        .option('--offset <n>', '候选条目起始偏移（配合 --items）', natural)
        .option('--limit <n>', '候选条目最多返回条数（配合 --items，默认 50）', positive),
      false
    ),
    false
  ).action(async (url: string, opts: InspectCommandOptions, command: Command) => {
    await withCancellation(async (signal) => {
      const { inspection, includePaths } = await runInspect(url, opts, signal)
      signal.throwIfAborted()
      output(command, toInspectPayload(inspection, includePaths), formatInspectRow)
    })
  })
}
