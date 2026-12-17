interface AgentClientEntry {
  id: string
  label: string
}

/**
 * 受支持的 AgentWeave 目标客户端目录，供 CLI、本地运行时与 Web UI 共同消费。
 */
export const AGENT_CLIENTS = [
  {
    id: 'codex',
    label: 'Codex'
  },
  {
    id: 'claude',
    label: 'Claude Code'
  },
  {
    id: 'cursor',
    label: 'Cursor'
  },
  {
    id: 'antigravity',
    label: 'Google Antigravity'
  },
  {
    id: 'pi',
    label: 'Pi'
  }
] as const satisfies readonly AgentClientEntry[]

export type AgentClientDefinition = (typeof AGENT_CLIENTS)[number]
export type AgentClient = AgentClientDefinition['id']

const AGENT_CLIENT_ALIASES: Readonly<Record<string, AgentClient>> = {
  'claude-code': 'claude'
}

export function listAgentClients(): readonly AgentClientDefinition[] {
  return AGENT_CLIENTS
}

export function isAgentClient(value: unknown): value is AgentClient {
  return typeof value === 'string' && AGENT_CLIENTS.some((client) => client.id === value)
}

/**
 * 将客户端标识归一化为标准 AgentWeave 目标 ID，兼容历史别名 `claude-code`。
 */
export function normalizeAgentClient(value: unknown): AgentClient | null {
  if (typeof value !== 'string') return null
  const normalized = value.trim().toLowerCase()
  if (isAgentClient(normalized)) return normalized
  return AGENT_CLIENT_ALIASES[normalized] ?? null
}

export function getAgentClientDefinition(client: AgentClient): AgentClientDefinition {
  const definition = AGENT_CLIENTS.find((item) => item.id === client)
  if (!definition) throw new Error(`未知 Agent 客户端：${client}`)
  return definition
}
