import { describe, expect, it } from 'vitest'
import {
  getAgentClientDefinition,
  isAgentClient,
  listAgentClients,
  normalizeAgentClient
} from '../agent-clients.js'

describe('agent-clients', () => {
  it('暴露 5 个与 AgentWeave 对齐的目标客户端', () => {
    expect(listAgentClients().map((item) => item.id)).toEqual([
      'codex',
      'claude',
      'cursor',
      'antigravity',
      'pi'
    ])
    expect(getAgentClientDefinition('claude')).toEqual({
      id: 'claude',
      label: 'Claude Code'
    })
  })

  it('严格校验标准客户端 ID 并通过 normalizeAgentClient 兼容 claude-code 别名', () => {
    expect(isAgentClient('claude')).toBe(true)
    expect(isAgentClient('claude-code')).toBe(false)
    expect(isAgentClient('vscode')).toBe(false)

    expect(normalizeAgentClient('claude')).toBe('claude')
    expect(normalizeAgentClient('claude-code')).toBe('claude')
    expect(normalizeAgentClient('  Claude-Code  ')).toBe('claude')
    expect(normalizeAgentClient('CODEX')).toBe('codex')
    expect(normalizeAgentClient('vscode')).toBeNull()
    expect(normalizeAgentClient(123)).toBeNull()
    expect(normalizeAgentClient(null)).toBeNull()
  })
})
