import {
  normalizeAgentClient,
  type AgentClient,
  type AgentIntegrationActionResult,
  type AgentIntegrationStatus
} from '@loci/shared'
import type { Command } from 'commander'
import {
  isJsonOutput,
  jsonOption,
  output,
  withRuntime,
  type OutputOptions
} from '../command-runtime.js'
import { CliError, errorMessage } from '../errors.js'
import type { CliRuntime } from '../runtime.js'
import { confirmWrite, selectMany } from '../ui.js'

interface SetupBatchResult {
  targets: AgentClient[]
  results: AgentIntegrationActionResult[]
  failures: Array<{ client: AgentClient; error: string }>
}

const STATUS_LABELS: Record<AgentIntegrationStatus['status'], string> = {
  installed: '已接入',
  outdated: '可更新',
  missing: '未接入',
  attention: '需处理',
  unavailable: '暂不可用'
}

function service(runtime: CliRuntime) {
  if (!runtime.agentIntegration) throw new Error('Agent 接入资源不可用')
  return runtime.agentIntegration
}

function resolveClientList(refs: readonly string[]): AgentClient[] {
  const unique: AgentClient[] = []
  for (const ref of refs) {
    const client = normalizeAgentClient(ref)
    if (!client) throw new CliError(`不支持的 Agent 客户端：${ref}`, 2)
    if (!unique.includes(client)) unique.push(client)
  }
  return unique
}

function isRemovable(status: AgentIntegrationStatus): boolean {
  return (
    status.status === 'installed' ||
    status.status === 'outdated' ||
    status.paths.length > 0 ||
    status.legacyPending
  )
}

function formatClientHint(status: AgentIntegrationStatus): string {
  const detected = status.detected ? '已检测到' : '未检测到'
  return `${detected} · ${STATUS_LABELS[status.status]}`
}

function formatStatusLine(status: AgentIntegrationStatus): string {
  const detected = status.detected ? '已检测' : '未检测'
  const detail = status.message ? ` — ${status.message}` : ''
  return `${status.label} (${status.client}): ${STATUS_LABELS[status.status]} [${detected}]${detail}`
}

function formatActionText(result: AgentIntegrationActionResult): string {
  const lines = [formatStatusLine(result.status)]
  if (result.legacyCleaned.length > 0) {
    lines.push(`已清理旧版配置: ${result.legacyCleaned.join(', ')}`)
  }
  for (const warning of result.warnings) {
    lines.push(`警告: ${warning}`)
  }
  return lines.join('\n')
}

function formatBatchText(
  summary: SetupBatchResult,
  emptyMessage: string,
  failureLabel: string
): string {
  if (summary.targets.length === 0) return emptyMessage
  const lines = summary.results.map(formatActionText)
  for (const failure of summary.failures) {
    lines.push(`${failure.client}: ${failureLabel} — ${failure.error}`)
  }
  return lines.join('\n')
}

function hasAttentionState(status: AgentIntegrationStatus): boolean {
  return status.status === 'attention' || status.status === 'unavailable'
}

async function runBatchSetup(targets: readonly AgentClient[]): Promise<SetupBatchResult> {
  return withRuntime(async (runtime): Promise<SetupBatchResult> => {
    const agentService = service(runtime)
    const results: AgentIntegrationActionResult[] = []
    const failures: Array<{ client: AgentClient; error: string }> = []
    for (const client of targets) {
      try {
        results.push(await agentService.setup(client))
      } catch (error) {
        failures.push({ client, error: errorMessage(error) })
      }
    }
    return { targets: [...targets], results, failures }
  })
}

async function runBatchRemove(targets: readonly AgentClient[]): Promise<SetupBatchResult> {
  return withRuntime(async (runtime): Promise<SetupBatchResult> => {
    const agentService = service(runtime)
    const results: AgentIntegrationActionResult[] = []
    const failures: Array<{ client: AgentClient; error: string }> = []
    for (const client of targets) {
      try {
        results.push(await agentService.remove(client))
      } catch (error) {
        failures.push({ client, error: errorMessage(error) })
      }
    }
    return { targets: [...targets], results, failures }
  })
}

/** 注册 Agent 接入、状态查询与移除命令，底层复用本地运行时与 AgentWeave。 */
export function registerSetupCommand(program: Command): void {
  const setup = jsonOption(
    program.command('setup [clients...]').description('通过 AgentWeave 插件接入主流 AI 编程助手')
  ).option('--all', '自动接入所有已检测且可用的客户端')

  setup.action(
    async (refs: string[], opts: OutputOptions & { all?: boolean }, command: Command) => {
      const json = isJsonOutput(command)
      if (opts.all) {
        if (refs.length > 0) throw new CliError('不能同时指定客户端名称和 --all', 2)
        const statuses = await withRuntime((runtime) => service(runtime).list())
        const candidates = statuses
          .filter((item) => item.detected && item.cliAvailable !== false)
          .map((item) => item.client)
        const summary = await runBatchSetup(candidates)
        if (
          summary.failures.length > 0 ||
          summary.results.some((item) => hasAttentionState(item.status))
        ) {
          process.exitCode = 1
        }
        output(command, summary, (value) =>
          formatBatchText(
            value,
            '未检测到可自动接入的客户端，可指定客户端名称（如 loci setup cursor）进行接入。',
            '接入失败'
          )
        )
        return
      }

      if (refs.length === 1) {
        const result = await withRuntime((runtime) => service(runtime).setup(refs[0]!))
        if (hasAttentionState(result.status)) process.exitCode = 1
        output(command, result, formatActionText)
        return
      }

      let targets: AgentClient[]
      if (refs.length > 1) {
        targets = resolveClientList(refs)
      } else {
        const statuses = await withRuntime((runtime) => service(runtime).list())
        const available = statuses.filter((item) => item.cliAvailable !== false)
        if (available.length === 0) {
          output(
            command,
            { targets: [], results: [], failures: [] } satisfies SetupBatchResult,
            () => '当前没有可用的客户端，请先安装对应客户端 CLI 后重试。'
          )
          return
        }
        targets = await selectMany<AgentClient>({
          message: '请选择要接入的 Agent 客户端（空格切换，回车确认）',
          choices: available.map((item) => ({
            value: item.client,
            label: `${item.label} (${item.client})`,
            hint: formatClientHint(item)
          })),
          initialValues: available.filter((item) => item.detected).map((item) => item.client),
          nonInteractiveMessage: '请指定 Agent 客户端',
          json
        })
      }

      const summary = await runBatchSetup(targets)
      if (
        summary.failures.length > 0 ||
        summary.results.some((item) => hasAttentionState(item.status))
      ) {
        process.exitCode = 1
      }
      output(command, summary, (value) =>
        formatBatchText(value, '未选择任何可接入客户端。', '接入失败')
      )
    }
  )

  jsonOption(setup.command('status [client]').description('查看 Agent 接入状态')).action(
    async (ref: string | undefined, _opts: OutputOptions, command: Command) => {
      const result = await withRuntime<AgentIntegrationStatus | AgentIntegrationStatus[]>(
        async (runtime) =>
          ref === undefined ? service(runtime).list() : service(runtime).inspect(ref)
      )
      output(command, result, (value) =>
        Array.isArray(value) ? value.map(formatStatusLine).join('\n') : formatStatusLine(value)
      )
    }
  )

  jsonOption(setup.command('remove [clients...]').description('移除 Agent 接入配置'))
    .option('--all', '移除所有已接入或含残留配置的客户端')
    .option('--yes', '跳过确认')
    .action(
      async (
        refs: string[],
        opts: OutputOptions & { all?: boolean; yes?: boolean },
        command: Command
      ) => {
        const json = isJsonOutput(command)
        if (opts.all && refs.length > 0) {
          throw new CliError('不能同时指定客户端名称和 --all', 2)
        }

        if (refs.length === 1 && !opts.all) {
          await confirmWrite(`移除 ${refs[0]} 的 Loci 接入配置？`, opts.yes, json)
          const result = await withRuntime((runtime) => service(runtime).remove(refs[0]!))
          if (result.status.status === 'attention') process.exitCode = 1
          output(command, result, formatActionText)
          return
        }

        let targets: AgentClient[]
        let confirmLabels: string[]
        if (refs.length > 1) {
          targets = resolveClientList(refs)
          confirmLabels = targets
        } else {
          const statuses = await withRuntime((runtime) => service(runtime).list())
          const removable = statuses.filter(isRemovable)
          if (removable.length === 0) {
            output(command, { targets: [], results: [] }, () => '当前没有已接入的客户端')
            return
          }
          targets = opts.all
            ? removable.map((item) => item.client)
            : await selectMany<AgentClient>({
                message: '请选择要移除接入配置的 Agent 客户端（空格切换，回车确认）',
                choices: removable.map((item) => ({
                  value: item.client,
                  label: `${item.label} (${item.client})`,
                  hint: formatClientHint(item)
                })),
                initialValues: removable.map((item) => item.client),
                nonInteractiveMessage: '请指定要移除的 Agent 客户端，或使用 --all',
                json
              })
          confirmLabels = targets.map(
            (client) => removable.find((item) => item.client === client)?.label ?? client
          )
        }

        await confirmWrite(`移除 ${confirmLabels.join('、')} 的 Loci 接入配置？`, opts.yes, json)
        const summary = await runBatchRemove(targets)
        if (
          summary.failures.length > 0 ||
          summary.results.some((item) => item.status.status === 'attention')
        ) {
          process.exitCode = 1
        }
        output(command, summary, (value) =>
          formatBatchText(value, '当前没有已接入的客户端', '移除失败')
        )
      }
    )
}
