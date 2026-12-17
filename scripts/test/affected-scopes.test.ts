import { describe, expect, it } from 'vitest'
import { detectAffectedScopes, listQualityScopes } from '../affected-scopes.mts'

describe('detectAffectedScopes', () => {
  it('CLI 修改只检查 CLI', () => {
    const scopes = detectAffectedScopes(['apps/cli/src/index.ts', 'apps/cli/vitest.config.ts'])

    expect(listQualityScopes(scopes)).toEqual(['cli'])
  })

  it('Web 修改同时检查 Web 和 CLI 分发包', () => {
    const scopes = detectAffectedScopes(['apps/web/src/App.tsx'])

    expect(listQualityScopes(scopes)).toEqual(['cli', 'web'])
  })

  it('Core 修改传播到全部依赖方', () => {
    const scopes = detectAffectedScopes(['packages/core/src/index.ts'])

    expect(listQualityScopes(scopes)).toEqual(['core', 'shared', 'runtime', 'cli', 'web'])
  })

  it('Shared 修改传播到全部依赖方', () => {
    const scopes = detectAffectedScopes(['packages/shared/src/index.ts'])

    expect(listQualityScopes(scopes)).toEqual(['core', 'shared', 'runtime', 'cli', 'web'])
  })

  it('AgentWeave 插件源码和配置修改触发 Runtime 和 CLI 检查与构建', () => {
    const sourceScopes = detectAffectedScopes([
      'agentweave/plugin.json',
      'agentweave/rules/loci.md',
      'agentweave/skills/use-loci/SKILL.md',
      'agentweave/skills/use-loci/agents/openai.yaml'
    ])
    const configScopes = detectAffectedScopes(['agentweave.config.ts'])

    expect(listQualityScopes(sourceScopes)).toEqual(['runtime', 'cli'])
    expect(listQualityScopes(configScopes)).toEqual(['runtime', 'cli'])
  })

  it('根配置和锁文件执行全量检查', () => {
    const scopes = detectAffectedScopes(['pnpm-lock.yaml'])

    expect(listQualityScopes(scopes)).toEqual([
      'root',
      'scripts',
      'core',
      'shared',
      'runtime',
      'cli',
      'web'
    ])
  })

  it('普通 Markdown 修改不触发代码检查', () => {
    const scopes = detectAffectedScopes(['docs/PRD.md', 'README.md'])

    expect(scopes.code).toBe(false)
    expect(listQualityScopes(scopes)).toEqual([])
  })
})
