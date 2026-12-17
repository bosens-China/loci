import { lstatSync, readFileSync, realpathSync, rmSync, statSync, unlinkSync } from 'node:fs'
import { resolve } from 'node:path'
import type { AgentClient } from '@loci/shared'
import { writeFileAtomically } from './atomic-file.js'

const LEGACY_START_RE = /^<!-- loci:start -->(?=\r?$)/gm
const LEGACY_END_RE = /^<!-- loci:end -->(?=\r?$)/gm
const LEGACY_SKILL_DIR = 'use-loci'
const LEGACY_SKILL_MARKER = '.loci-skill.json'
const PI_RULE_FILES = ['AGENTS.override.md', 'AGENTS.md', 'AGENTS.MD', 'CLAUDE.md', 'CLAUDE.MD']

export interface LegacyAgentInspection {
  paths: string[]
  warnings: string[]
}

export interface LegacyAgentCleanupResult {
  cleaned: string[]
  warnings: string[]
}

/** 只读扫描旧版 Loci 全局规则区块与 `.loci-skill.json` 标记的旧版 Skill 目录。 */
export function inspectLegacyAgentArtifacts(
  client: AgentClient,
  homeDir: string
): LegacyAgentInspection {
  const paths: string[] = []
  const warnings: string[] = []
  for (const filePath of existingLegacyRulePaths(client, homeDir)) {
    const parsed = analyzeLegacyRuleFile(filePath)
    if (parsed.kind === 'found') paths.push(filePath)
    else if (parsed.kind === 'malformed') warnings.push(parsed.warning)
  }
  const skillDir = legacySkillPath(client, homeDir)
  if (isLegacyLociSkillDir(skillDir)) paths.push(skillDir)
  return { paths, warnings }
}

/** 清理旧版 Loci 全局规则区块与受管 Skill 目录；遇到异常标记时跳过并告警。 */
export function cleanupLegacyAgentArtifacts(
  client: AgentClient,
  homeDir: string
): LegacyAgentCleanupResult {
  const cleaned: string[] = []
  const warnings: string[] = []
  for (const filePath of existingLegacyRulePaths(client, homeDir)) {
    const parsed = analyzeLegacyRuleFile(filePath)
    if (parsed.kind === 'malformed') warnings.push(parsed.warning)
    if (parsed.kind !== 'found') continue
    if (
      client === 'cursor' &&
      isEmptyOrLegacyCursorMdc(parsed.next) &&
      !lstatSync(filePath).isSymbolicLink()
    ) {
      unlinkSync(filePath)
    } else writeFileAtomically(filePath, parsed.next)
    cleaned.push(filePath)
  }
  const skillDir = legacySkillPath(client, homeDir)
  if (isLegacyLociSkillDir(skillDir)) {
    rmSync(skillDir, { recursive: true, force: true })
    cleaned.push(skillDir)
  }
  return { cleaned, warnings }
}

function resolvePiAgentDir(homeDir: string): string {
  const override = process.env.PI_CODING_AGENT_DIR?.trim()
  if (!override) return resolve(homeDir, '.pi', 'agent')
  if (override === '~') return resolve(homeDir)
  if (override.startsWith('~/') || (process.platform === 'win32' && override.startsWith('~\\'))) {
    return resolve(homeDir, override.slice(2))
  }
  return resolve(override)
}

function existingLegacyRulePaths(client: AgentClient, homeDir: string): string[] {
  const candidates =
    client === 'pi'
      ? PI_RULE_FILES.map((name) => resolve(resolvePiAgentDir(homeDir), name))
      : {
          codex: [
            resolve(homeDir, '.codex/AGENTS.override.md'),
            resolve(homeDir, '.codex/AGENTS.md')
          ],
          claude: [resolve(homeDir, '.claude/CLAUDE.md')],
          cursor: [resolve(homeDir, '.cursor/rules/loci.mdc')],
          antigravity: [resolve(homeDir, '.gemini/GEMINI.md')]
        }[client]
  const seen = new Set<string>()
  return candidates.filter((filePath) => {
    if (!statSync(filePath, { throwIfNoEntry: false })?.isFile()) return false
    const canonical = realpathSync.native(filePath)
    if (seen.has(canonical)) return false
    seen.add(canonical)
    return true
  })
}

function legacySkillPath(client: AgentClient, homeDir: string): string {
  if (client === 'pi') return resolve(resolvePiAgentDir(homeDir), 'skills', LEGACY_SKILL_DIR)
  const rel = {
    codex: '.agents',
    claude: '.claude',
    cursor: '.cursor',
    antigravity: '.gemini/config'
  }[client]
  return resolve(homeDir, rel, 'skills', LEGACY_SKILL_DIR)
}

function analyzeLegacyRuleFile(
  filePath: string
): { kind: 'none' } | { kind: 'malformed'; warning: string } | { kind: 'found'; next: string } {
  const content = readFileSync(filePath, 'utf8')
  const starts = [...content.matchAll(LEGACY_START_RE)]
  const ends = [...content.matchAll(LEGACY_END_RE)]
  if (starts.length === 0 && ends.length === 0) return { kind: 'none' }
  if (starts.length !== ends.length) {
    return { kind: 'malformed', warning: `旧版 Loci 规则标记不完整，未自动清理：${filePath}` }
  }
  const ranges: Array<[number, number]> = []
  for (let i = 0; i < starts.length; i += 1) {
    const [start, end] = [starts[i]!, ends[i]!]
    if (end.index <= start.index || (i + 1 < starts.length && starts[i + 1]!.index < end.index)) {
      return { kind: 'malformed', warning: `旧版 Loci 规则标记顺序异常，未自动清理：${filePath}` }
    }
    const endPos = end.index + end[0].length
    ranges.push([
      start.index,
      endPos + (content.startsWith('\r\n', endPos) ? 2 : content[endPos] === '\n' ? 1 : 0)
    ])
  }
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  let next = content
  for (let i = ranges.length - 1; i >= 0; i -= 1) {
    const [startIdx, endIdx] = ranges[i]!
    const before = next.slice(0, startIdx).replace(/(?:\r?\n)+$/u, '')
    const after = next.slice(endIdx).replace(/^(?:\r?\n)+/u, '')
    next =
      !before && !after
        ? ''
        : !before
          ? after
          : !after
            ? `${before}${eol}`
            : `${before}${eol}${eol}${after}`
  }
  return { kind: 'found', next }
}

function isEmptyOrLegacyCursorMdc(content: string): boolean {
  const trimmed = content.replaceAll('\r\n', '\n').trim()
  if (!trimmed) return true
  const match = /^---\n([\s\S]*?)\n---$/u.exec(trimmed)
  if (!match) return false
  const lines = match[1]!
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const desc = 'description: 优先使用 Loci 查询技术文档'
  return (
    lines.includes(desc) &&
    lines.includes('alwaysApply: true') &&
    lines.every(
      (line) => line === desc || line === 'alwaysApply: true' || /^globs:\s*$/u.test(line)
    )
  )
}

function isLegacyLociSkillDir(dir: string): boolean {
  const stat = lstatSync(dir, { throwIfNoEntry: false })
  if (!stat?.isDirectory() || stat.isSymbolicLink()) return false
  const markerPath = resolve(dir, LEGACY_SKILL_MARKER)
  const markerStat = lstatSync(markerPath, { throwIfNoEntry: false })
  if (!markerStat?.isFile() || markerStat.isSymbolicLink()) return false
  try {
    const marker = JSON.parse(readFileSync(markerPath, 'utf8')) as Record<string, unknown>
    return (
      marker.schemaVersion === 1 && marker.provider === 'loci' && marker.name === LEGACY_SKILL_DIR
    )
  } catch {
    return false
  }
}
