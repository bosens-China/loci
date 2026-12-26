import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import {
  resolveAntigravityRoot,
  resolveBuiltinTargetRoot,
  type LoadedBuildArtifacts,
  type UninstalledTargetOutcome
} from '@agentweave/install'
import type { AgentClient } from '@loci/shared'

const MANAGED_BLOCK_START_RE = /^[ \t]*<!--\s*agentweave:loci:start\s*-->[ \t]*$/gm
const MANAGED_BLOCK_END_RE = /^[ \t]*<!--\s*agentweave:loci:end\s*-->[ \t]*$/gm
const PI_OWNERSHIP_FILE = '.agentweave-package.json'
const CODEX_PLUGIN_ALIAS = '.codex-plugin/plugin.json'

interface SnapshotTree {
  files: Map<string, Buffer>
  modes: Map<string, number>
}

type InstallSteps = NonNullable<
  LoadedBuildArtifacts['manifest']['targets'][number]['install']
>['steps']

/** 比对已安装的 AgentWeave 插件文件、注册项与受管规则区块是否落后于当前构建产物。 */
export async function isInstalledPluginOutdated(
  client: AgentClient,
  pluginName: string,
  home: string,
  artifacts: LoadedBuildArtifacts,
  installed: UninstalledTargetOutcome
): Promise<boolean> {
  const summary = artifacts.manifest.targets.find((item) => item.targetId === client)
  if (!summary) return false
  const builtTree = readSnapshotTree(resolve(artifacts.buildDir, summary.dir))
  if (!builtTree) return false
  if (client === 'cursor') {
    const destDir = join(
      await resolveBuiltinTargetRoot('cursor', home),
      'plugins/local',
      pluginName
    )
    return !snapshotMatchesDir(builtTree, destDir)
  }
  if (client === 'antigravity') {
    const destDir = join(await resolveAntigravityRoot(home), 'plugins', pluginName)
    return !snapshotMatchesDir(builtTree, destDir)
  }
  if (client === 'pi') {
    const piRoot = await resolveBuiltinTargetRoot('pi', home)
    const destDir = join(piRoot, 'agentweave-packages', pluginName)
    if (!snapshotMatchesDir(builtTree, destDir, new Set([PI_OWNERSHIP_FILE]))) return true
    if (!hasPiPackageEntry(join(piRoot, 'settings.json'), destDir)) return true
    return !(await instructionStepMatches(client, home, summary.install?.steps))
  }
  const targetRoot = await resolveBuiltinTargetRoot(client, home)
  const expectedMarket = `agentweave-${pluginName}-${hashSnapshotTree(builtTree).slice(0, 16)}`
  const marketsRoot = join(targetRoot, 'plugins/agentweave-marketplaces')
  const expectedMarketDir = join(marketsRoot, expectedMarket)
  if (!installed.paths.some((item) => resolve(item) === resolve(expectedMarketDir))) return true
  if (hasStaleMarkets(marketsRoot, pluginName, expectedMarket)) return true
  const ignored =
    client === 'codex' && !builtTree.files.has(CODEX_PLUGIN_ALIAS)
      ? new Set([CODEX_PLUGIN_ALIAS])
      : undefined
  if (!snapshotMatchesDir(builtTree, join(expectedMarketDir, 'plugins', pluginName), ignored)) {
    return true
  }
  return !(await instructionStepMatches(client, home, summary.install?.steps))
}

function readSnapshotTree(root: string): SnapshotTree | null {
  if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) return null
  const files = new Map<string, Buffer>()
  const modes = new Map<string, number>()
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    )) {
      const fullPath = join(current, entry.name)
      const stat = lstatSync(fullPath)
      if (stat.isSymbolicLink()) continue
      if (stat.isDirectory()) walk(fullPath)
      else if (stat.isFile()) {
        const rel = relative(root, fullPath).split(sep).join('/')
        files.set(rel, readFileSync(fullPath))
        if ((stat.mode & 0o111) !== 0) modes.set(rel, stat.mode & 0o777)
      }
    }
  }
  walk(root)
  return { files, modes }
}

function hashSnapshotTree(tree: SnapshotTree): string {
  const hash = createHash('sha256')
  for (const rel of [...tree.files.keys()].sort()) {
    hash
      .update(rel)
      .update('\0')
      .update(tree.files.get(rel)!)
      .update(String(tree.modes.get(rel) ?? 0))
  }
  return hash.digest('hex')
}

function snapshotMatchesDir(built: SnapshotTree, destDir: string, ignored?: Set<string>): boolean {
  const actual = readSnapshotTree(destDir)
  if (!actual) return false
  const actualKeys = [...actual.files.keys()].filter((key) => !ignored?.has(key))
  if (actualKeys.length !== built.files.size) return false
  for (const [rel, expectedBytes] of built.files) {
    const actualBytes = actual.files.get(rel)
    if (!actualBytes || !actualBytes.equals(expectedBytes)) return false
  }
  return true
}

function hasStaleMarkets(marketsRoot: string, pluginName: string, expectedMarket: string): boolean {
  if (!statSync(marketsRoot, { throwIfNoEntry: false })?.isDirectory()) return false
  const prefix = `agentweave-${pluginName}-`
  return readdirSync(marketsRoot, { withFileTypes: true }).some(
    (entry) => entry.isDirectory() && entry.name.startsWith(prefix) && entry.name !== expectedMarket
  )
}

function hasPiPackageEntry(settingsPath: string, expectedDir: string): boolean {
  try {
    const raw = JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>
    if (!Array.isArray(raw.packages)) return false
    return raw.packages.some((item) => {
      if (typeof item === 'string') return resolve(item) === resolve(expectedDir)
      if (item && typeof item === 'object' && 'source' in item && typeof item.source === 'string') {
        return resolve(item.source) === resolve(expectedDir)
      }
      return false
    })
  } catch {
    return false
  }
}

async function instructionStepMatches(
  client: 'codex' | 'claude' | 'pi',
  home: string,
  steps: InstallSteps | undefined
): Promise<boolean> {
  const step = steps?.find((item) => item.type === 'upsert-instruction-block')
  if (!step || step.type !== 'upsert-instruction-block') return true
  const resolvePath = async (raw: string): Promise<string> => {
    const piPrefix = '{{piRoot}}/'
    if (client === 'pi' && raw.startsWith(piPrefix)) {
      return join(await resolveBuiltinTargetRoot('pi', home), raw.slice(piPrefix.length))
    }
    if (client === 'codex' && raw.startsWith('~/.codex/')) {
      return join(await resolveBuiltinTargetRoot('codex', home), raw.slice(9))
    }
    if (client === 'claude' && raw.startsWith('~/.claude/')) {
      return join(await resolveBuiltinTargetRoot('claude', home), raw.slice(10))
    }
    return raw.startsWith('~/') ? join(home, raw.slice(2)) : resolve(raw)
  }
  let rawText: string | null = null
  for (const override of step.overridePaths ?? []) {
    const candidate = await resolvePath(override)
    if (statSync(candidate, { throwIfNoEntry: false })?.isFile()) {
      const text = readFileSync(candidate, 'utf8')
      if (text.trim()) {
        rawText = text
        break
      }
    }
  }
  if (rawText === null) {
    const defaultPath = await resolvePath(step.path)
    if (!statSync(defaultPath, { throwIfNoEntry: false })?.isFile()) return false
    rawText = readFileSync(defaultPath, 'utf8')
  }
  const starts = [...rawText.matchAll(MANAGED_BLOCK_START_RE)]
  const ends = [...rawText.matchAll(MANAGED_BLOCK_END_RE)]
  if (starts.length !== 1 || ends.length !== 1) return false
  const startEnd = starts[0]!.index + starts[0]![0].length
  const endStart = ends[0]!.index
  if (endStart < startEnd) return false
  const actualBody = rawText
    .slice(startEnd, endStart)
    .replace(/\r\n/g, '\n')
    .replace(/^\n|\n$/g, '')
    .replace(/\n+$/u, '')
  const expectedBody = step.content.replace(/\r\n/g, '\n').replace(/\n+$/u, '')
  return actualBody === expectedBody
}
