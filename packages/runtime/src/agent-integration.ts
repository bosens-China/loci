import { homedir } from 'node:os'
import { resolve } from 'node:path'
import {
  detectInstalledTarget,
  findExecutable,
  inspectInstalledPluginTargets,
  installFromBuildManifest,
  loadBuildArtifacts,
  uninstallPlugin,
  type LoadedBuildArtifacts
} from '@agentweave/install'
import {
  getAgentClientDefinition,
  listAgentClients,
  normalizeAgentClient,
  type AgentClient,
  type AgentIntegrationActionResult,
  type AgentIntegrationState,
  type AgentIntegrationStatus
} from '@loci/shared'
import { cleanupLegacyAgentArtifacts, inspectLegacyAgentArtifacts } from './agent-legacy-cleanup.js'
import { isInstalledPluginOutdated } from './agent-plugin-check.js'
import { RuntimeLockedError, acquireRuntimeLock, type RuntimeLock } from './runtime-lock.js'

const PLUGIN_NAME = 'loci'

export const AGENT_INTEGRATION_LOCK_WAIT_TIMEOUT_MS = 20_000
export const AGENT_INTEGRATION_LOCK_RETRY_INTERVAL_MS = 50

export interface AgentIntegrationOptions {
  dataDir: string
  pluginBuildDir: string
  homeDir?: string
  owner?: string
}

interface ActiveOperation {
  action: 'setup' | 'remove'
  promise: Promise<AgentIntegrationActionResult>
}

/** CLI 与本机 Web 共用的 AgentWeave 全局插件接入编排。 */
export class AgentIntegrationService {
  private readonly active = new Map<AgentClient, ActiveOperation>()

  constructor(private readonly options: AgentIntegrationOptions) {}

  async list(): Promise<AgentIntegrationStatus[]> {
    const artifacts = await loadBuildArtifacts(this.options.pluginBuildDir)
    const results: AgentIntegrationStatus[] = []
    for (const client of listAgentClients()) {
      results.push(await this.inspectClient(client.id, artifacts))
    }
    return results
  }

  async inspect(client: unknown): Promise<AgentIntegrationStatus> {
    const selected = requireAgentClient(client)
    const artifacts = await loadBuildArtifacts(this.options.pluginBuildDir)
    return this.inspectClient(selected, artifacts)
  }

  setup(client: unknown): Promise<AgentIntegrationActionResult> {
    return this.enqueue(requireAgentClient(client), 'setup', (selected) =>
      this.performSetup(selected)
    )
  }

  remove(client: unknown): Promise<AgentIntegrationActionResult> {
    return this.enqueue(requireAgentClient(client), 'remove', (selected) =>
      this.performRemove(selected)
    )
  }

  private resolveHome(): string {
    return resolve(this.options.homeDir ?? homedir())
  }

  private enqueue(
    client: AgentClient,
    action: 'setup' | 'remove',
    operation: (client: AgentClient) => Promise<AgentIntegrationActionResult>
  ): Promise<AgentIntegrationActionResult> {
    const current = this.active.get(client)
    if (current?.action === action) return current.promise
    const previous = current?.promise.catch(() => undefined) ?? Promise.resolve()
    const promise = previous.then(() => this.withClientLock(client, () => operation(client)))
    const active = { action, promise }
    this.active.set(client, active)
    const clear = () => {
      if (this.active.get(client) === active) this.active.delete(client)
    }
    void promise.then(clear, clear)
    return promise
  }

  private async withClientLock<T>(client: AgentClient, operation: () => Promise<T>): Promise<T> {
    const lock = await acquireAgentLock(
      this.options.dataDir,
      `agent-integration-${client}`,
      this.options.owner ?? 'Agent 全局接入'
    )
    try {
      return await operation()
    } finally {
      lock.release()
    }
  }

  private async inspectClient(
    client: AgentClient,
    artifacts: LoadedBuildArtifacts
  ): Promise<AgentIntegrationStatus> {
    const home = this.resolveHome()
    const label = getAgentClientDefinition(client).label
    const targetSummary = artifacts.manifest.targets.find((item) => item.targetId === client)
    const detected = await detectInstalledTarget(client, targetSummary?.install, home)
    const cliAvailable = isNativeCliClient(client)
      ? (await findExecutable([client], home)) !== null
      : undefined
    const [installed] = await inspectInstalledPluginTargets({
      pluginName: PLUGIN_NAME,
      targets: [client],
      home
    })
    const found = installed?.found ?? false
    const paths = installed?.paths ?? []
    const legacy = inspectLegacyAgentArtifacts(client, home)
    const legacyPaths = legacy.paths
    const legacyPending = legacyPaths.length > 0
    const outdated = found
      ? await isInstalledPluginOutdated(client, PLUGIN_NAME, home, artifacts, installed!)
      : false
    const warnings = dedupe([...(installed?.warnings ?? []), ...legacy.warnings])
    const { status, message } = deriveStatus({
      client,
      label,
      detected,
      cliAvailable,
      found,
      outdated,
      legacyPending,
      legacyWarnings: legacy.warnings
    })
    return {
      client,
      label,
      detected,
      ...(cliAvailable !== undefined ? { cliAvailable } : {}),
      status,
      paths,
      legacyPending,
      legacyPaths,
      warnings,
      message
    }
  }

  private async performSetup(client: AgentClient): Promise<AgentIntegrationActionResult> {
    const home = this.resolveHome()
    const artifacts = await loadBuildArtifacts(this.options.pluginBuildDir)
    if (isNativeCliClient(client) && !(await findExecutable([client], home))) {
      throw new Error(
        `未找到 ${getAgentClientDefinition(client).label} 命令行程序（${client}），请先安装后再接入`
      )
    }
    const before = await this.inspectClient(client, artifacts)
    const legacy = cleanupLegacyAgentArtifacts(client, home)
    const installed = await installFromBuildManifest({
      buildDir: artifacts.buildDir,
      manifest: artifacts.manifest,
      targets: [client],
      plugins: [PLUGIN_NAME],
      home,
      collectFailures: true
    })
    if (installed.failures?.length) throw new Error(installed.failures[0]!.message)
    const status = await this.inspectClient(client, artifacts)
    if (installed.cleanupPending) status.cleanupPending = true
    const installWarnings = installed.results.flatMap((item) => item.warnings)
    const changed =
      legacy.cleaned.length > 0 ||
      before.status !== 'installed' ||
      installed.results.some((item) => item.method === 'package' && item.filesWritten > 0)
    return {
      action: 'setup',
      changed,
      status,
      legacyCleaned: legacy.cleaned,
      warnings: dedupe([...legacy.warnings, ...installWarnings, ...status.warnings])
    }
  }

  private async performRemove(client: AgentClient): Promise<AgentIntegrationActionResult> {
    const home = this.resolveHome()
    const [installed] = await inspectInstalledPluginTargets({
      pluginName: PLUGIN_NAME,
      targets: [client],
      home
    })
    const warnings: string[] = []
    let uninstalled = false
    if (installed?.found) {
      const removed = await uninstallPlugin({ pluginName: PLUGIN_NAME, targets: [client], home })
      warnings.push(...removed.results.flatMap((item) => item.warnings))
      uninstalled = removed.results.some(
        (item) => item.found && (item.removedItems.length > 0 || item.paths.length > 0)
      )
    }
    const legacy = cleanupLegacyAgentArtifacts(client, home)
    warnings.push(...legacy.warnings)
    const artifacts = await loadBuildArtifacts(this.options.pluginBuildDir)
    const status = await this.inspectClient(client, artifacts)
    return {
      action: 'remove',
      changed: uninstalled || legacy.cleaned.length > 0,
      status,
      legacyCleaned: legacy.cleaned,
      warnings: dedupe([...warnings, ...status.warnings])
    }
  }
}

function requireAgentClient(client: unknown): AgentClient {
  const normalized = normalizeAgentClient(client)
  if (!normalized) throw new Error(`不支持的 Agent 客户端：${String(client)}`)
  return normalized
}

function isNativeCliClient(client: AgentClient): client is 'codex' | 'claude' {
  return client === 'codex' || client === 'claude'
}

function deriveStatus(input: {
  client: AgentClient
  label: string
  detected: boolean
  cliAvailable?: boolean
  found: boolean
  outdated: boolean
  legacyPending: boolean
  legacyWarnings: string[]
}): { status: AgentIntegrationState; message: string | null } {
  const { client, label, detected, cliAvailable, found, outdated, legacyPending, legacyWarnings } =
    input
  if (legacyWarnings.length > 0) return { status: 'attention', message: legacyWarnings[0]! }
  if (cliAvailable === false) {
    if (!found && !legacyPending) {
      return {
        status: 'unavailable',
        message: detected
          ? `已检测到 ${label}，但未找到 ${client} 命令行程序，暂无法自动接入。`
          : `未找到 ${client} 命令行程序，安装 ${label} CLI 后即可接入。`
      }
    }
    return {
      status: 'attention',
      message: found
        ? `已检测到插件，但未找到 ${client} 命令行程序，无法自动更新或卸载。`
        : `检测到旧版 Loci 配置，但未找到 ${client} 命令行程序，可先移除旧配置或安装 CLI 后接入。`
    }
  }
  if (found) {
    if (legacyPending) {
      return {
        status: 'attention',
        message: '检测到旧版 Loci 规则或 Skill，重新接入将自动清理并同步最新版。'
      }
    }
    if (outdated) {
      return {
        status: 'outdated',
        message: '本地插件版本或规则配置已过期，可重新接入更新到当前版本。'
      }
    }
    return { status: 'installed', message: null }
  }
  if (legacyPending) {
    return {
      status: 'attention',
      message: '检测到旧版 Loci 规则或 Skill，接入时将自动清理旧配置并安装新版插件。'
    }
  }
  return { status: 'missing', message: null }
}

function dedupe(items: readonly string[]): string[] {
  return [...new Set(items.filter(Boolean))]
}

async function acquireAgentLock(dataDir: string, key: string, owner: string): Promise<RuntimeLock> {
  const deadline = Date.now() + AGENT_INTEGRATION_LOCK_WAIT_TIMEOUT_MS
  while (true) {
    try {
      return acquireRuntimeLock(dataDir, key, owner)
    } catch (error) {
      if (!(error instanceof RuntimeLockedError)) throw error
      if (Date.now() >= deadline) {
        throw new RuntimeLockedError(
          `等待${error.record?.owner ?? '其他 Loci 入口'}完成超时，请稍后重试`,
          error.record
        )
      }
      await new Promise<void>((resolvePromise) =>
        setTimeout(resolvePromise, AGENT_INTEGRATION_LOCK_RETRY_INTERVAL_MS)
      )
    }
  }
}
