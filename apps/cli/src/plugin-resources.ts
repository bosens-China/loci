import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PLUGIN_MANIFEST_FILE = 'agentweave-build.json'

/**
 * 解析 CLI 内置的 AgentWeave 插件构建产物目录。
 * 发布包优先读取同目录下的 resources/plugin，源码开发与测试环境回退到仓库根目录的 dist/agentweave。
 */
export function resolveCliPluginResourceDir(moduleUrl = import.meta.url): string {
  const candidates = [
    resolve(fileURLToPath(new URL('./resources/plugin/', moduleUrl))),
    resolve(fileURLToPath(new URL('./resources/plugin/agentweave/', moduleUrl))),
    resolve(fileURLToPath(new URL('../../../dist/agentweave/', moduleUrl)))
  ]
  for (const dir of candidates) {
    if (existsSync(join(dir, PLUGIN_MANIFEST_FILE))) return dir
  }
  throw new Error(`未找到内置 Agent 插件构建产物（缺少 ${PLUGIN_MANIFEST_FILE}）`)
}
