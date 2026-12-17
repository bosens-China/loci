import { defineConfig } from '@agentweave/core'

/**
 * Loci AgentWeave 插件构建配置，显式构建全部 5 个受支持客户端产物。
 */
export default defineConfig({
  outDir: 'dist/agentweave',
  targets: ['codex', 'claude', 'cursor', 'antigravity', 'pi'],
  rules: {
    fallbackToInstructions: true
  },
  marketplace: false
})
