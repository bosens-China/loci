import { accessSync, constants, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomically } from './atomic-file.js'

export interface BrowserReadyMarker {
  executable: string
  size: number
  mtimeMs: number
  playwrightVersion: string
  verifiedAt: string
}

export const BROWSER_READY_MARKER_FILE = '.loci-headless-shell-ready.json'

/** 读取常规可执行文件的路径、修改时间与大小签名，供状态缓存失效判断使用。 */
export function readExecutableSignature(executablePath: string): string | null {
  if (!executablePath) return null
  try {
    const stat = statSync(executablePath)
    return stat.isFile() ? `${executablePath}:${stat.mtimeMs}:${stat.size}` : null
  } catch {
    return null
  }
}

/** 检查目标路径是否为可执行常规文件，并返回体积与修改时间签名。 */
export function readExecutableStat(path: string): { size: number; mtimeMs: number } | null {
  if (!path) return null
  try {
    accessSync(path, constants.X_OK)
    const stat = statSync(path)
    return stat.isFile() ? { size: stat.size, mtimeMs: stat.mtimeMs } : null
  } catch {
    return null
  }
}

/** 读取原子就绪标记；缺失或格式损坏时一律视为未就绪。 */
export function readBrowserReadyMarker(browsersPath: string): BrowserReadyMarker | null {
  try {
    const raw = readFileSync(join(browsersPath, BROWSER_READY_MARKER_FILE), 'utf8')
    const parsed = JSON.parse(raw) as Partial<BrowserReadyMarker>
    if (
      typeof parsed.executable !== 'string' ||
      typeof parsed.size !== 'number' ||
      !Number.isFinite(parsed.size) ||
      typeof parsed.mtimeMs !== 'number' ||
      !Number.isFinite(parsed.mtimeMs) ||
      typeof parsed.playwrightVersion !== 'string' ||
      typeof parsed.verifiedAt !== 'string'
    ) {
      return null
    }
    return {
      executable: parsed.executable,
      size: parsed.size,
      mtimeMs: parsed.mtimeMs,
      playwrightVersion: parsed.playwrightVersion,
      verifiedAt: parsed.verifiedAt
    }
  } catch {
    return null
  }
}

/** 仅在安装与启动验证通过后以临时文件 + rename 原子落盘就绪标记。 */
export function writeBrowserReadyMarker(
  browsersPath: string,
  executable: string,
  playwrightVersion: string
): BrowserReadyMarker {
  const stat = readExecutableStat(executable)
  if (!stat) throw new Error('浏览器安装完成，但没有找到 Chromium headless shell 可执行文件。')
  const marker: BrowserReadyMarker = {
    executable,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    playwrightVersion,
    verifiedAt: new Date().toISOString()
  }
  writeFileAtomically(join(browsersPath, BROWSER_READY_MARKER_FILE), JSON.stringify(marker))
  return marker
}

export function removeBrowserReadyMarker(browsersPath: string): void {
  rmSync(join(browsersPath, BROWSER_READY_MARKER_FILE), { force: true })
}

/** 只有可执行文件存在且路径、体积、修改时间与 Playwright 版本全部匹配就绪标记才视为已安装。 */
export function isBrowserReady(
  browsersPath: string,
  executable: string,
  playwrightVersion: string
): boolean {
  const stat = readExecutableStat(executable)
  if (!stat) return false
  const marker = readBrowserReadyMarker(browsersPath)
  if (!marker) return false
  return (
    marker.executable === executable &&
    marker.size === stat.size &&
    marker.mtimeMs === stat.mtimeMs &&
    marker.playwrightVersion === playwrightVersion
  )
}
