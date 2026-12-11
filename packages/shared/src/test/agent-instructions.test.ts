import { describe, expect, it } from 'vitest'
import {
  LOCI_AGENT_INSTRUCTIONS,
  LOCI_CONTEXT7_AGENT_INSTRUCTIONS,
  LOCI_CONTEXT7_COMPATIBILITY,
  LOCI_INSTRUCTIONS_END,
  LOCI_INSTRUCTIONS_START,
  mergeLociAgentInstructions,
  removeLociAgentInstructions
} from '../agent-instructions.js'

describe('Loci Agent 全局规则区块', () => {
  it.each([LOCI_AGENT_INSTRUCTIONS, LOCI_CONTEXT7_AGENT_INSTRUCTIONS])(
    '包含破坏性写操作授权约束',
    (instructions) => {
      expect(instructions).toContain('require explicit user authorization')
    }
  )

  it('追加规则并保持重复执行幂等', () => {
    const first = mergeLociAgentInstructions('# 我的规则\n')

    expect(first).toContain(`# 我的规则\n\n${LOCI_AGENT_INSTRUCTIONS}`)
    expect(mergeLociAgentInstructions(first)).toBe(first)
  })

  it('只替换受管区块并保留 CRLF 与其他内容', () => {
    const current = [
      '# 前置规则',
      '',
      LOCI_INSTRUCTIONS_START,
      '旧内容',
      LOCI_INSTRUCTIONS_END,
      '',
      '# 后置规则',
      ''
    ].join('\r\n')

    const next = mergeLociAgentInstructions(current)

    expect(next).toContain('# 前置规则\r\n\r\n<!-- loci:start -->')
    expect(next).toContain('<!-- loci:end -->\r\n\r\n# 后置规则')
    expect(next).not.toContain('旧内容')
  })

  it('把成对的 Context7 规则替换为组合区块并保持幂等', () => {
    const current = [
      '<!-- context7 -->',
      'Use `npx ctx7@latest library` before reading documentation.',
      '<!-- context7 -->',
      '',
      '# 我的其他规则',
      ''
    ].join('\n')

    const first = mergeLociAgentInstructions(current, { migrateContext7: true })

    expect(first).not.toContain('<!-- context7 -->')
    expect(first).toContain(LOCI_CONTEXT7_COMPATIBILITY)
    expect(first).toContain('## Context7 fallback')
    expect(first).toContain('# 我的其他规则')
    expect(mergeLociAgentInstructions(first, { migrateContext7: true })).toBe(first)
  })

  it('迁移旧版 Loci 与 Context7 组合区块并保留其他内容', () => {
    const current = [
      '<!-- loci-context7:start -->',
      '# Technical Documentation: Loci First, Context7 Fallback',
      'Run `npx ctx7@latest docs` only after Loci.',
      '<!-- loci-context7:end -->',
      '',
      '# 我的其他规则',
      ''
    ].join('\r\n')

    const first = mergeLociAgentInstructions(current, { migrateContext7: true })

    expect(first).not.toContain('loci-context7:start')
    expect(first).not.toContain('loci-context7:end')
    expect(first).toContain(LOCI_CONTEXT7_COMPATIBILITY)
    expect(first).toContain('# 我的其他规则')
    expect(first).toContain('\r\n')
    expect(first.match(/<!-- loci:start -->/g)).toHaveLength(1)
    expect(mergeLociAgentInstructions(first, { migrateContext7: true })).toBe(first)
  })

  it('迁移 Context7 时保留已有 Loci 区块位置与其他内容', () => {
    const current = [
      '<!-- context7:start -->',
      'Run `ctx7 docs`.',
      '<!-- context7:end -->',
      '',
      '# 中间规则',
      '',
      LOCI_INSTRUCTIONS_START,
      '旧 Loci 内容',
      LOCI_INSTRUCTIONS_END,
      ''
    ].join('\r\n')

    const next = mergeLociAgentInstructions(current, { migrateContext7: true })

    expect(next).not.toContain('context7:start')
    expect(next).not.toContain('旧 Loci 内容')
    expect(next).toContain('# 中间规则\r\n\r\n<!-- loci:start -->')
    expect(next.match(/<!-- loci:start -->/g)).toHaveLength(1)
  })

  it('只在显式迁移时处理 Context7', () => {
    const current = '<!-- context7 -->\nRun `ctx7 docs`.\n<!-- context7 -->\n'
    const next = mergeLociAgentInstructions(current)

    expect(next).toContain(current)
    expect(next).not.toContain(LOCI_CONTEXT7_COMPATIBILITY)
  })

  it('Context7 后装时把已有 Loci 区块升级为组合规则', () => {
    const current = mergeLociAgentInstructions('# 我的规则\n')
    const next = mergeLociAgentInstructions(current, { context7Available: true })

    expect(current).not.toContain(LOCI_CONTEXT7_COMPATIBILITY)
    expect(next).toContain(LOCI_CONTEXT7_COMPATIBILITY)
    expect(next).toContain('# 我的规则')
    expect(mergeLociAgentInstructions(next, { context7Available: true })).toBe(next)
  })

  it('已有组合规则后再次出现 Context7 区块时仍收敛为单一区块', () => {
    const combined = mergeLociAgentInstructions('', { context7Available: true })
    const current = `${combined}\n<!-- context7:start -->\n新 Context7 规则\n<!-- context7:end -->\n`
    const next = mergeLociAgentInstructions(current, { migrateContext7: true })

    expect(next).not.toContain('<!-- context7:start -->')
    expect(next).not.toContain('<!-- context7:end -->')
    expect(next.match(/<!-- loci:start -->/g)).toHaveLength(1)
    expect(next).toContain(LOCI_CONTEXT7_COMPATIBILITY)
  })

  it('拒绝不完整或无法安全定位的 Context7 规则', () => {
    expect(() =>
      mergeLociAgentInstructions('<!-- context7 -->\nRun `ctx7 docs`.\n', {
        migrateContext7: true
      })
    ).toThrow()
    expect(() =>
      mergeLociAgentInstructions('Run `npx ctx7@latest docs` before answering.\n', {
        migrateContext7: true
      })
    ).toThrow()
    expect(() =>
      mergeLociAgentInstructions('<!-- loci-context7:start -->\nRun `ctx7 docs`.\n', {
        migrateContext7: true
      })
    ).toThrow()
    expect(() =>
      mergeLociAgentInstructions(
        '<!-- loci-context7:start -->\n旧规则\n<!-- loci-context7:end -->\n<!-- context7 -->\n新规则\n<!-- context7 -->\n',
        { migrateContext7: true }
      )
    ).toThrow()
  })

  it('拒绝不完整、重复或逆序标记', () => {
    expect(() => mergeLociAgentInstructions(LOCI_INSTRUCTIONS_START)).toThrow()
    expect(() =>
      mergeLociAgentInstructions(
        `${LOCI_INSTRUCTIONS_START}\n${LOCI_INSTRUCTIONS_START}\n${LOCI_INSTRUCTIONS_END}\n${LOCI_INSTRUCTIONS_END}`
      )
    ).toThrow()
    expect(() =>
      mergeLociAgentInstructions(`${LOCI_INSTRUCTIONS_END}\n${LOCI_INSTRUCTIONS_START}`)
    ).toThrow()
  })

  it('移除受管区块时只收敛接缝处多余空行并保留原换行符与用户空行', () => {
    const crlfMiddle = [
      '',
      '# 前置规则一',
      '',
      '',
      '# 前置规则二',
      '',
      LOCI_INSTRUCTIONS_START,
      '受管内容',
      LOCI_INSTRUCTIONS_END,
      '',
      '# 后置规则一',
      '',
      '',
      '# 后置规则二',
      ''
    ].join('\r\n')

    expect(removeLociAgentInstructions(crlfMiddle)).toEqual({
      removed: true,
      content: [
        '',
        '# 前置规则一',
        '',
        '',
        '# 前置规则二',
        '',
        '# 后置规则一',
        '',
        '',
        '# 后置规则二',
        ''
      ].join('\r\n')
    })

    const crlfTop = [
      LOCI_INSTRUCTIONS_START,
      '受管内容',
      LOCI_INSTRUCTIONS_END,
      '',
      '# 用户规则',
      '',
      ''
    ].join('\r\n')
    expect(removeLociAgentInstructions(crlfTop)).toEqual({
      removed: true,
      content: ['# 用户规则', '', ''].join('\r\n')
    })

    const lfTail = [
      '',
      '',
      '# 用户规则一',
      '',
      '',
      '# 用户规则二',
      '',
      LOCI_INSTRUCTIONS_START,
      '受管内容',
      LOCI_INSTRUCTIONS_END,
      ''
    ].join('\n')
    expect(removeLociAgentInstructions(lfTail)).toEqual({
      removed: true,
      content: ['', '', '# 用户规则一', '', '', '# 用户规则二', ''].join('\n')
    })
  })
})
