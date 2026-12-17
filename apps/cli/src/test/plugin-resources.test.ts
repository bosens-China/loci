import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveCliPluginResourceDir } from '../plugin-resources.js'

const directories: string[] = []

afterEach(() => {
  directories.splice(0).forEach((directory) => rmSync(directory, { recursive: true, force: true }))
})

describe('CLI AgentWeave 插件静态资源', () => {
  it('源码运行时回退到仓库根目录的 dist/agentweave', () => {
    const directory = resolveCliPluginResourceDir()

    expect(existsSync(join(directory, 'agentweave-build.json'))).toBe(true)
  })

  it('构建产物优先读取同目录下复制的 resources/plugin', () => {
    const root = mkdtempSync(join(tmpdir(), 'loci-cli-plugin-assets-'))
    directories.push(root)
    const resourceDir = join(root, 'dist/resources/plugin')
    mkdirSync(resourceDir, { recursive: true })
    writeFileSync(join(resourceDir, 'agentweave-build.json'), '{"version":2}\n')

    expect(resolveCliPluginResourceDir(pathToFileURL(join(root, 'dist/index.js')).href)).toBe(
      resourceDir
    )
  })

  it('缺少 agentweave-build.json 时抛出明确错误', () => {
    const root = mkdtempSync(join(tmpdir(), 'loci-cli-plugin-missing-'))
    directories.push(root)
    const entry = join(root, 'a/b/c/index.js')
    mkdirSync(join(root, 'a/b/c/resources/plugin'), { recursive: true })

    expect(() => resolveCliPluginResourceDir(pathToFileURL(entry).href)).toThrow(
      'agentweave-build.json'
    )
  })
})
