import type {
  AgentIntegrationActionResult,
  AgentIntegrationState,
  AgentIntegrationStatus
} from '@loci/shared'

export type AgentIntegrationActionIntent = 'setup' | 'update' | 'remove'
export type AgentIntegrationFeedback =
  | 'attention'
  | 'unavailable'
  | 'setup-completed'
  | 'update-completed'
  | 'unchanged'
  | 'removed'
  | 'remove-unchanged'

export const AGENT_INTEGRATION_FEEDBACK_META: Record<
  AgentIntegrationFeedback,
  { level: 'success' | 'info' | 'warning'; text: string }
> = {
  unavailable: { level: 'warning', text: '当前客户端暂不可用，请按卡片说明完成前置条件后重试' },
  attention: { level: 'warning', text: '操作存在提醒事项，请查看客户端卡片中的说明' },
  unchanged: { level: 'info', text: '当前接入已是最新' },
  'update-completed': { level: 'success', text: 'Agent 接入配置已更新' },
  'setup-completed': { level: 'success', text: 'Agent 接入已完成' },
  removed: { level: 'success', text: '已移除 Loci 接入配置' },
  'remove-unchanged': { level: 'info', text: '当前没有可移除的 Loci 接入配置' }
}

export const AGENT_STATE_META: Record<
  AgentIntegrationState,
  { label: string; color: string; description: string }
> = {
  installed: {
    label: '已接入',
    color: 'success',
    description: 'Loci 插件已安装就绪，可直接检索本地文档库'
  },
  outdated: {
    label: '可更新',
    color: 'processing',
    description: '检测到新版 Loci 插件，点击更新配置同步到最新版本'
  },
  missing: {
    label: '未接入',
    color: 'default',
    description: '尚未接入 Loci，点击一键接入安装插件'
  },
  attention: {
    label: '需处理',
    color: 'warning',
    description: '接入状态存在异常，请查看下方提示后处理'
  },
  unavailable: {
    label: '暂不可用',
    color: 'error',
    description: '未检测到所需客户端命令行工具，暂无法自动安装'
  }
}

/** 统计已接入与需处理的客户端数量。 */
export function summarizeAgentStatuses(list: readonly AgentIntegrationStatus[]): {
  installedCount: number
  attentionCount: number
} {
  let installedCount = 0
  let attentionCount = 0
  for (const item of list) {
    if (item.status === 'installed') installedCount += 1
    if (
      item.status === 'outdated' ||
      item.status === 'attention' ||
      item.status === 'unavailable' ||
      item.legacyPending
    ) {
      attentionCount += 1
    }
  }
  return { installedCount, attentionCount }
}

/** 判断指定客户端是否存在已安装插件或待清理的旧版接入配置。 */
export function canRemoveAgentIntegration(status: AgentIntegrationStatus): boolean {
  return (
    status.status === 'installed' ||
    status.status === 'outdated' ||
    status.paths.length > 0 ||
    status.legacyPending
  )
}

/** 结合按钮意图与实际操作结果，推导统一的用户提示类型。 */
export function resolveAgentIntegrationFeedback(
  result: AgentIntegrationActionResult,
  intent: AgentIntegrationActionIntent
): AgentIntegrationFeedback {
  if (result.action === 'remove') {
    if (result.status.status === 'attention' || result.warnings.length > 0) return 'attention'
    return result.changed ? 'removed' : 'remove-unchanged'
  }
  if (result.status.status === 'unavailable') return 'unavailable'
  if (result.status.status === 'attention' || result.warnings.length > 0) return 'attention'
  if (!result.changed) return 'unchanged'
  return intent === 'update' ? 'update-completed' : 'setup-completed'
}
