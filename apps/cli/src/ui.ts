import { confirm, isCancel, select } from '@clack/prompts'
import { CliCanceledError, CliError } from './errors.js'

/** 非交互终端、CI 环境或显式传入 --json 时禁止进入阻塞式交互提示。 */
export function isNonInteractiveTerminal(): boolean {
  return (
    !process.stdin.isTTY ||
    !process.stderr.isTTY ||
    Boolean(process.env.CI) ||
    process.argv.includes('--json')
  )
}

/** 即使 stdout 被重定向，交互提示也只写到 stderr。 */
export async function confirmWrite(
  message: string | (() => string | Promise<string>),
  yes?: boolean,
  json?: boolean
): Promise<void> {
  if (yes) return
  if (isNonInteractiveTerminal() || json) {
    throw new CliError('非交互终端请传入 --yes 跳过确认', 2)
  }
  const reply = await confirm({
    message: typeof message === 'string' ? message : await message(),
    initialValue: false,
    output: process.stderr
  })
  if (isCancel(reply) || !reply) throw new CliCanceledError()
}

export async function selectClient<T extends string>(
  options: { value: T; label: string }[],
  json?: boolean
): Promise<T> {
  if (isNonInteractiveTerminal() || json) throw new CliError('请指定 Agent 客户端', 2)
  const selected = await select<string>({
    message: '请选择 Agent 客户端',
    options,
    output: process.stderr
  })
  if (isCancel(selected)) throw new CliCanceledError()
  return selected as T
}
