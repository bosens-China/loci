import { describe, expect, it } from 'vitest'
import type { AgentIntegrationActionResult, AgentIntegrationStatus } from '@loci/shared'
import {
  canRemoveAgentIntegration,
  resolveAgentIntegrationFeedback
} from '@/pages/agent-integration-state'

describe('Agent 接入操作状态', () => {
  it('正确判断是否存在可移除的插件或旧版配置', () => {
    expect(canRemoveAgentIntegration(createStatus({ status: 'installed' }))).toBe(true)
    expect(canRemoveAgentIntegration(createStatus({ status: 'outdated' }))).toBe(true)
    expect(
      canRemoveAgentIntegration(createStatus({ status: 'missing', paths: ['/tmp/loci'] }))
    ).toBe(true)
    expect(
      canRemoveAgentIntegration(
        createStatus({ status: 'unavailable', legacyPending: true, legacyPaths: ['/tmp/old'] })
      )
    ).toBe(true)
    expect(canRemoveAgentIntegration(createStatus({ status: 'missing' }))).toBe(false)
    expect(canRemoveAgentIntegration(createStatus({ status: 'unavailable' }))).toBe(false)
  })

  it('区分首次接入、更新配置、幂等无变化与异常状态', () => {
    expect(resolveAgentIntegrationFeedback(createResult({ changed: true }), 'setup')).toBe(
      'setup-completed'
    )
    expect(resolveAgentIntegrationFeedback(createResult({ changed: true }), 'update')).toBe(
      'update-completed'
    )
    expect(resolveAgentIntegrationFeedback(createResult({ changed: false }), 'update')).toBe(
      'unchanged'
    )
    expect(
      resolveAgentIntegrationFeedback(
        createResult({ status: createStatus({ status: 'unavailable' }) }),
        'setup'
      )
    ).toBe('unavailable')
    expect(
      resolveAgentIntegrationFeedback(
        createResult({ status: createStatus({ status: 'attention' }) }),
        'setup'
      )
    ).toBe('attention')
    // 上游附带非阻塞 warnings 但最终状态为 installed 时，仍按成功/无变化反馈
    expect(
      resolveAgentIntegrationFeedback(
        createResult({
          changed: true,
          status: createStatus({ status: 'installed' }),
          warnings: ['upstream informational warning']
        }),
        'setup'
      )
    ).toBe('setup-completed')
    expect(
      resolveAgentIntegrationFeedback(
        createResult({
          changed: true,
          status: createStatus({ status: 'installed' }),
          warnings: ['upstream informational warning']
        }),
        'update'
      )
    ).toBe('update-completed')
    expect(
      resolveAgentIntegrationFeedback(
        createResult({
          changed: false,
          status: createStatus({ status: 'installed' }),
          warnings: ['upstream informational warning']
        }),
        'update'
      )
    ).toBe('unchanged')
  })

  it('区分移除成功、无可移除项与需处理的移除结果', () => {
    expect(
      resolveAgentIntegrationFeedback(
        createResult({
          action: 'remove',
          changed: true,
          status: createStatus({ status: 'missing' })
        }),
        'remove'
      )
    ).toBe('removed')
    expect(
      resolveAgentIntegrationFeedback(
        createResult({
          action: 'remove',
          changed: false,
          status: createStatus({ status: 'missing' })
        }),
        'remove'
      )
    ).toBe('remove-unchanged')
    // 移除后状态已为 missing 时，附带非阻塞 warnings 仍返回移除结果
    expect(
      resolveAgentIntegrationFeedback(
        createResult({
          action: 'remove',
          changed: true,
          status: createStatus({ status: 'missing' }),
          warnings: ['upstream informational warning']
        }),
        'remove'
      )
    ).toBe('removed')
    expect(
      resolveAgentIntegrationFeedback(
        createResult({
          action: 'remove',
          changed: false,
          status: createStatus({ status: 'missing' }),
          warnings: ['upstream informational warning']
        }),
        'remove'
      )
    ).toBe('remove-unchanged')
    // 仅当最终状态仍为 attention 时才返回需处理提示
    expect(
      resolveAgentIntegrationFeedback(
        createResult({
          action: 'remove',
          changed: true,
          status: createStatus({ status: 'attention' }),
          warnings: ['未清理标记不匹配的旧规则']
        }),
        'remove'
      )
    ).toBe('attention')
  })
})

function createStatus(overrides: Partial<AgentIntegrationStatus> = {}): AgentIntegrationStatus {
  return {
    client: 'codex',
    label: 'Codex',
    detected: true,
    cliAvailable: true,
    status: 'installed',
    paths: [],
    legacyPending: false,
    legacyPaths: [],
    warnings: [],
    message: null,
    ...overrides
  }
}

function createResult(
  overrides: Partial<AgentIntegrationActionResult> = {}
): AgentIntegrationActionResult {
  return {
    action: 'setup',
    changed: true,
    status: createStatus(),
    legacyCleaned: [],
    warnings: [],
    ...overrides
  }
}
