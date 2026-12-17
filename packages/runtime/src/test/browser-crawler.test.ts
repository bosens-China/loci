import { chmodSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  browserInstallationStatus,
  browserStatus,
  ensureBrowserInstalled,
  parseBrowserCommandProgress,
  writeBrowserReadyMarker
} from '../browser-crawler.js'

const { closeBrowser, launchBrowser } = vi.hoisted(() => ({
  closeBrowser: vi.fn(),
  launchBrowser: vi.fn()
}))

vi.mock('playwright-core', () => ({ chromium: { launch: launchBrowser } }))

describe('browserStatus', () => {
  let directory: string

  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), 'loci-browser-'))
  })

  beforeEach(() => {
    rmSync(directory, { recursive: true, force: true })
    mkdirSync(directory, { recursive: true })
    closeBrowser.mockReset().mockResolvedValue(undefined)
    launchBrowser.mockReset().mockResolvedValue({ close: closeBrowser, version: () => '133.0' })
  })

  afterAll(() => {
    rmSync(directory, { recursive: true, force: true })
  })

  it('未安装时返回 headless shell 的缺失状态且不尝试启动', async () => {
    const status = await browserStatus(directory)
    expect(status).toMatchObject({ installed: false, launchable: false, error: null })
    expect(status.executable).toContain(directory)
    expect(status.executable).toContain('chromium_headless_shell-')
    expect(status.executable).not.toMatch(/[\\/]chromium-\d+/)
    expect(launchBrowser).not.toHaveBeenCalled()
  })

  it('仅有未校验可执行文件但缺少就绪标记时仍视为未就绪且不启动', async () => {
    const missing = browserInstallationStatus(directory)
    createExecutable(missing.executable)

    expect(browserInstallationStatus(directory).installed).toBe(false)
    const status = await browserStatus(directory)
    expect(status).toMatchObject({ installed: false, launchable: false, error: null })
    expect(launchBrowser).not.toHaveBeenCalled()

    const verified = await browserStatus(directory, { requireReadyMarker: false })
    expect(verified).toMatchObject({
      installed: true,
      executable: missing.executable,
      launchable: true,
      chromiumVersion: '133.0',
      error: null
    })
  })

  it('写入原子就绪标记后视为已安装，文件变更后自动失效', async () => {
    const missing = browserInstallationStatus(directory)
    createExecutable(missing.executable)
    writeBrowserReadyMarker(directory, missing.executable, missing.playwrightVersion)

    expect(browserInstallationStatus(directory).installed).toBe(true)
    const status = await browserStatus(directory)
    expect(status).toMatchObject({
      installed: true,
      executable: missing.executable,
      launchable: true,
      chromiumVersion: '133.0',
      error: null
    })

    const nextMtime = new Date(Date.now() + 5_000)
    utimesSync(missing.executable, nextMtime, nextMtime)
    expect(browserInstallationStatus(directory).installed).toBe(false)
  })

  it('缺失时自动触发安装器并校验就绪标记，无需手工提示', async () => {
    const { executable, playwrightVersion } = browserInstallationStatus(directory)
    let installed = false
    await ensureBrowserInstalled(directory, undefined, async () => {
      installed = true
      createExecutable(executable)
      writeBrowserReadyMarker(directory, executable, playwrightVersion)
    })
    expect(installed).toBe(true)
    expect(browserInstallationStatus(directory).installed).toBe(true)
  })

  it('传入交互回调时仍支持通过回调触发安装并校验就绪标记', async () => {
    const { executable, playwrightVersion } = browserInstallationStatus(directory)
    let prompted = false
    await ensureBrowserInstalled(
      directory,
      async (install) => {
        prompted = true
        await install()
      },
      async () => {
        createExecutable(executable)
        writeBrowserReadyMarker(directory, executable, playwrightVersion)
      }
    )
    expect(prompted).toBe(true)
    expect(browserInstallationStatus(directory).installed).toBe(true)
  })
})

describe('parseBrowserCommandProgress', () => {
  it('从 Playwright 非 TTY 输出中读取下载百分比', () => {
    expect(parseBrowserCommandProgress('|■■■■      |  45% of 184.6 MiB')).toEqual({
      progress: 45,
      message: '正在下载 Chromium headless shell（184.6 MiB）'
    })
  })
})

function createExecutable(path: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, '#!/bin/sh\nexit 0\n')
  chmodSync(path, 0o755)
}
