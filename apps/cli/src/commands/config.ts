import type { ThemeMode } from '@loci/shared'
import type { Command } from 'commander'
import { jsonOption, output, withRuntime, type OutputOptions } from '../command-runtime.js'
import { CliError } from '../errors.js'

const THEME_MODES = ['auto', 'light', 'dark'] as const satisfies readonly ThemeMode[]

function isThemeMode(value: string): value is ThemeMode {
  return (THEME_MODES as readonly string[]).includes(value)
}

function formatTheme(value: { theme: ThemeMode }): string {
  return `theme\t${value.theme}`
}

/** 仅暴露界面偏好配置，底层抓取并发、重试与限流策略由运行时自动控制。 */
export function registerConfigCommands(program: Command): void {
  const config = jsonOption(program.command('config').description('查看和修改本地偏好设置'))
  const list = async (_opts: OutputOptions, command: Command) => {
    const settings = await withRuntime((r) => r.database.getSettings())
    output(command, { theme: settings.theme }, formatTheme)
  }
  config.action(list)
  jsonOption(config.command('list').description('显示本地设置')).action(list)
  jsonOption(
    config.command('set <key> <value>').description('设置 theme（auto、light、dark）')
  ).action(async (name: string, value: string, _opts: OutputOptions, command: Command) => {
    if (name !== 'theme') throw new CliError(`未知设置：${name}（目前仅支持 theme）`, 2)
    if (!isThemeMode(value)) {
      throw new CliError(`主题仅支持 ${THEME_MODES.join('、')}`, 2)
    }
    const result = await withRuntime((r) => r.patchAppSettings({ theme: value }))
    output(command, { theme: result.theme }, formatTheme)
  })
}
