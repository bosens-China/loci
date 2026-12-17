import { embeddingModelId } from '@loci/runtime'
import { formatBytes, type EmbeddingModelId, type EmbeddingModelStatus } from '@loci/shared'
import type { Command } from 'commander'
import {
  isJsonOutput,
  jsonOption,
  output,
  withCancellation,
  withRuntime,
  type OutputOptions
} from '../command-runtime.js'
import { CliError } from '../errors.js'
import { isNonInteractiveTerminal, selectMany } from '../ui.js'

function statusLabel(status: EmbeddingModelStatus): string {
  const state =
    status.operation?.error ??
    (
      {
        downloading: '正在下载',
        indexing: '正在建索引',
        failed: '失败',
        cancelled: '已取消'
      } as const
    )[status.operation?.phase ?? 'failed']
  if (!status.supported) return '此平台不支持'
  if (status.operation) return state
  if (!status.installed) return '未安装'
  return status.indexed === status.total ? '可用' : '待更新索引'
}

function describe(status: EmbeddingModelStatus): string {
  const label = statusLabel(status)
  const progress =
    status.operation?.phase === 'downloading'
      ? `${formatBytes(status.operation.downloadedBytes ?? 0)}/${formatBytes(status.downloadBytes)}`
      : `${status.indexed}/${status.total} 篇`
  return `${status.id}\t${status.name}\t${formatBytes(status.downloadBytes)}\t${label}\t${progress}`
}

async function resolveInstallTargets(
  values: readonly string[],
  json: boolean
): Promise<EmbeddingModelId[]> {
  if (values.length > 0) {
    return [...new Set(values.map((value) => embeddingModelId(value)))]
  }
  if (isNonInteractiveTerminal() || json) {
    throw new CliError('请指定要安装的模型（如 minilm、bge-m3）', 2)
  }
  const statuses = await withRuntime((r) => r.embeddings.list())
  const supported = statuses.filter((item) => item.supported)
  if (supported.length === 0) {
    throw new CliError('当前平台暂无支持的本机向量检索模型', 2)
  }
  const initialValues = supported
    .filter((item) => !item.installed || item.indexed < item.total)
    .map((item) => item.id)
  return selectMany<EmbeddingModelId>({
    message: '请选择要安装的本机向量检索模型（空格切换，回车确认）',
    choices: supported.map((item) => ({
      value: item.id,
      label: `${item.name}（${formatBytes(item.downloadBytes)}）`,
      hint: statusLabel(item)
    })),
    initialValues: initialValues.length > 0 ? initialValues : undefined,
    nonInteractiveMessage: '请指定要安装的模型（如 minilm、bge-m3）',
    json
  })
}

async function installOne(
  id: EmbeddingModelId,
  signal: AbortSignal
): Promise<EmbeddingModelStatus> {
  return withRuntime(async ({ embeddings }) => {
    embeddings.start(id)
    let previous = ''
    const timer = setInterval(() => {
      const current = embeddings.getStatus(id)
      const line = describe(current)
      if (line === previous) return
      previous = line
      process.stderr.write(`${line}\n`)
    }, 1000)
    timer.unref()
    try {
      return await embeddings.wait(id, signal)
    } finally {
      clearInterval(timer)
    }
  })
}

/** 注册本机向量检索模型的查询、安装（支持交互多选与批量）及取消命令。 */
export function registerModelCommands(program: Command): void {
  const models = jsonOption(program.command('model').description('管理可选的本机向量检索模型'))
  jsonOption(models.command('list').description('查看模型、下载大小和索引进度')).action(
    async (_opts: OutputOptions, command: Command) =>
      output(command, await withRuntime((r) => r.embeddings.list()), (items) =>
        items.map(describe).join('\n')
      )
  )
  jsonOption(
    models.command('install [models...]').description('安装模型并建立或更新本机索引')
  ).action(async (values: string[], _opts: OutputOptions, command: Command) => {
    const targets = await resolveInstallTargets(values, isJsonOutput(command))
    const results: EmbeddingModelStatus[] = []
    await withCancellation(async (signal) => {
      for (const id of targets) {
        const status = await installOne(id, signal)
        results.push(status)
        if (status.operation?.phase === 'failed') throw new Error(status.operation.error)
        if (status.operation?.phase === 'cancelled') {
          process.exitCode = 130
          break
        }
      }
    })
    const payload = values.length === 1 ? results[0]! : results
    output(command, payload, (value) =>
      Array.isArray(value) ? value.map(describe).join('\n') : describe(value)
    )
  })
  jsonOption(models.command('cancel <model>').description('取消正在进行的下载或建索引')).action(
    async (value: string, _opts: OutputOptions, command: Command) =>
      output(
        command,
        await withRuntime((r) => r.embeddings.cancel(embeddingModelId(value))),
        describe
      )
  )
}
