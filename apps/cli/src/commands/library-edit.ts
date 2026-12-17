import { normalizeUrl } from '@loci/core'
import { SourceContentRemovalRequired } from '@loci/runtime'
import {
  getSourcePatchContentRemovalRisk,
  normalizeExcludePathPattern,
  normalizeScopePath
} from '@loci/shared'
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

interface LibraryEditOptions extends OutputOptions {
  yes?: boolean
  name?: string
  category?: string
  version?: string
  url?: string
  scope?: string
  exclude?: string
}

function buildPatch(opts: LibraryEditOptions) {
  const url = opts.url !== undefined ? normalizeUrl(opts.url) : undefined
  const scopePath = opts.scope !== undefined ? normalizeScopePath(opts.scope) : undefined
  const excludePathPattern =
    opts.exclude !== undefined ? normalizeExcludePathPattern(opts.exclude) : undefined
  return {
    ...(opts.name !== undefined && { name: opts.name.trim() }),
    ...(opts.category !== undefined && { category: opts.category.trim() || null }),
    ...(opts.version !== undefined && { version: opts.version.trim() || null }),
    ...(url !== undefined && { url }),
    ...(scopePath !== undefined && { scopePath }),
    ...(excludePathPattern !== undefined && { excludePathPattern })
  }
}

/** 仅修改文档库名称、分类、版本与收录范围，不触发重新抓取，与 Web 编辑表单保持一致。 */
export function registerLibraryEditCommand(program: Command): void {
  jsonOption(
    program
      .command('edit <library>')
      .description('修改文档库名称、分类、版本或收录范围（不触发抓取）')
  )
    .option('--name <name>', '文档库名称')
    .option('--category <name>', '文档库分类，新分类将自动创建')
    .option('--version <ver>', '文档库版本')
    .option('--url <url>', '来源 URL')
    .option('--scope <path>', '收录路径（网页路径前缀或 GitHub 子目录）')
    .option('--exclude <pattern>', '排除路径正则，传空字符串可清除')
    .option('--yes', '确认可能裁剪已有正文的配置变更')
    .action(async (ref: string, opts: LibraryEditOptions, command: Command) => {
      const changes = buildPatch(opts)
      if (!Object.keys(changes).length) {
        throw new CliError('请至少提供一个要修改的配置项', 2)
      }
      const updated = await withRuntime(async (runtime) => {
        const source = library(runtime, ref)
        if (source.readOnly) throw new CliError('文档库只读', 2)
        const promptRemoval = async () =>
          confirmWrite(
            `更改「${source.name}」的收录范围或排除规则可能清理已有文档和指定页面，继续？`,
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
      output(
        command,
        updated,
        (item) => `${item.id}\t${item.name}\t${item.category}\t${item.version}\t${item.url}`
      )
    })
}
