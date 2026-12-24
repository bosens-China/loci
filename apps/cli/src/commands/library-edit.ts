import { normalizeUrl } from '@loci/core'
import { SourceContentRemovalRequired } from '@loci/runtime'
import { getSourcePatchContentRemovalRisk } from '@loci/shared'
import type { Command } from 'commander'
import {
  isJsonOutput,
  jsonOption,
  output,
  withRuntime,
  type OutputOptions
} from '../command-runtime.js'
import { CliError } from '../errors.js'
import { library } from '../resources.js'
import { confirmWrite } from '../ui.js'
import {
  addExcludeOptions,
  addSelectOptions,
  resolveExcludePathPattern,
  resolveIncludePaths,
  type ExcludeOptions,
  type SelectOptions
} from './crawl-options.js'

interface LibraryEditOptions extends OutputOptions, SelectOptions, ExcludeOptions {
  yes?: boolean
  name?: string
  category?: string
  version?: string
  url?: string
}

async function buildPatch(opts: LibraryEditOptions) {
  const url = opts.url !== undefined ? normalizeUrl(opts.url) : undefined
  const includePaths = await resolveIncludePaths(opts)
  const excludePathPattern = resolveExcludePathPattern(opts)
  return {
    ...(opts.name !== undefined && { name: opts.name.trim() }),
    ...(opts.category !== undefined && { category: opts.category.trim() || null }),
    ...(opts.version !== undefined && { version: opts.version.trim() || null }),
    ...(url !== undefined && { url }),
    ...(includePaths !== undefined && { includePaths }),
    ...(excludePathPattern !== undefined && { excludePathPattern })
  }
}

/** 修改文档库名称、分类、版本与收录范围/白名单，不触发重新抓取。 */
export function registerLibraryEditCommand(program: Command): void {
  addExcludeOptions(
    addSelectOptions(
      jsonOption(
        program
          .command('edit <library>')
          .description('修改文档库名称、分类、版本或收录范围（不触发抓取）')
      )
        .option('--name <name>', '文档库名称')
        .option('--category <name>', '文档库分类，新分类将自动创建')
        .option('--version <ver>', '文档库版本')
        .option('--url <url>', '来源 URL')
        .option('--yes', '确认可能裁剪已有正文的配置变更')
    )
  ).action(async (ref: string, opts: LibraryEditOptions, command: Command) => {
    const changes = await buildPatch(opts)
    if (!Object.keys(changes).length) {
      throw new CliError(
        '请至少提供一个要修改的配置项（--name、--category、--version、--url、--select、--clear-select、--exclude 或 --clear-exclude）',
        2
      )
    }
    const updated = await withRuntime(async (runtime) => {
      const source = library(runtime, ref)
      const promptRemoval = async () =>
        confirmWrite(
          `更改「${source.name}」的收录范围、白名单或排除规则可能清理已有文档和指定页面，继续？`,
          opts.yes,
          isJsonOutput(command)
        )
      let allowed = Boolean(opts.yes)
      if (!allowed && getSourcePatchContentRemovalRisk(source, changes)) {
        await promptRemoval()
        allowed = true
      }
      try {
        return runtime.patchSource(source.id, changes, allowed)
      } catch (error) {
        if (!(error instanceof SourceContentRemovalRequired)) throw error
        await promptRemoval()
        return runtime.patchSource(source.id, changes, true)
      }
    })
    output(command, updated, (item) => {
      const selected = item.includePaths?.length ? `\t白名单 ${item.includePaths.length} 项` : ''
      return `${item.id}\t${item.name}\t${item.category}\t${item.version}\t${item.url}${selected}`
    })
  })
}
