import {
  listAgentClients,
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
import { CliError } from '../errors.js'
import type { CliRuntime } from '../runtime.js'
import { confirmWrite, selectClient } from '../ui.js'

interface SetupAllResult {
  targets: AgentClient[]
  results: AgentIntegrationActionResult[]
  failures: Array<{ client: AgentClient; error: string }>
}

function service(runtime: CliRuntime) {
  if (!runtime.agentIntegration) throw new Error('Agent 接入资源不可用')
  return runtime.agentIntegration
}

async function resolveClient(ref?: string, json?: boolean): Promise<string> {
  return (
    ref ??
    selectClient(
      listAgentClients().map(({ id, label }) => ({ value: id, label })),
      json
    )
  )
}

function formatStatusLine(status: AgentIntegrationStatus): string {
  const detected = status.detected ? '已检测' : '未检测'
  const detail = status.message ? ` — ${status.message}` : ''
  return `${status.label} (${status.client}): ${status.status} [${detected}]${detail}`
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

function formatSetupAllText(summary: SetupAllResult): string {
  if (summary.targets.length === 0) {
    return '未检测到可自动接入的客户端，可指定客户端名称（如 loci setup cursor）进行接入。'
  }
  const lines = summary.results.map(formatActionText)
  for (const failure of summary.failures) {
    lines.push(`${failure.client}: 接入失败 — ${failure.error}`)
  }
  return lines.join('\n')
}

function hasAttentionState(status: AgentIntegrationStatus): boolean {
  return status.status === 'attention' || status.status === 'unavailable'
}

/** 注册 Agent 接入、状态查询与移除命令，底层复用本地运行时与 AgentWeave。 */
export function registerSetupCommand(program: Command): void {
  const setup = jsonOption(
    program.command('setup [client]').description('通过 AgentWeave 插件接入主流 AI 编程助手')
  ).option('--all', '自动接入所有已检测且可用的客户端')

  setup.action(
    async (ref: string | undefined, opts: OutputOptions & { all?: boolean }, command: Command) => {
      const json = isJsonOutput(command)
      if (opts.all) {
        if (ref !== undefined) throw new CliError('不能同时指定客户端名称和 --all', 2)
        const summary = await withRuntime(async (runtime): Promise<SetupAllResult> => {
          const agentService = service(runtime)
          const statuses = await agentService.list()
          const candidates = statuses.filter((item) => item.detected && item.cliAvailable !== false)
          const results: AgentIntegrationActionResult[] = []
          const failures: Array<{ client: AgentClient; error: string }> = []
          for (const candidate of candidates) {
            try {
              results.push(await agentService.setup(candidate.client))
            } catch (error) {
              failures.push({
                client: candidate.client,
                error: error instanceof Error ? error.message : String(error)
              })
            }
          }
          return {
            targets: candidates.map((item) => item.client),
            results,
            failures
          }
        })
        if (
          summary.failures.length > 0 ||
          summary.results.some((item) => hasAttentionState(item.status))
        ) {
          process.exitCode = 1
        }
        output(command, summary, formatSetupAllText)
        return
      }

      const target = await resolveClient(ref, json)
      const result = await withRuntime((runtime) => service(runtime).setup(target))
      if (hasAttentionState(result.status)) process.exitCode = 1
      output(command, result, formatActionText)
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

  jsonOption(setup.command('remove [client]').description('移除 Agent 接入配置'))
    .option('--yes', '跳过确认')
    .action(
      async (
        ref: string | undefined,
        opts: OutputOptions & { yes?: boolean },
        command: Command
      ) => {
        const json = isJsonOutput(command)
        const target = await resolveClient(ref, json)
        await confirmWrite(`移除 ${target} 的 Loci 接入配置？`, opts.yes, json)
        const result = await withRuntime((runtime) => service(runtime).remove(target))
        if (result.status.status === 'attention') process.exitCode = 1
        output(command, result, formatActionText)
      }
    )
}
