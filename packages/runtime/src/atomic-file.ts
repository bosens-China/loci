import {
  existsSync,
  lstatSync,
  mkdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import { basename, dirname, resolve } from 'node:path'

const MAX_SYMLINK_DEPTH = 40

/** 解析最终落盘路径；遇到悬空符号链接时逐跳解析目标，避免覆盖用户符号链接。 */
function resolveAtomicWriteTarget(path: string): string {
  let current = resolve(path)
  for (let depth = 0; depth < MAX_SYMLINK_DEPTH; depth += 1) {
    const stat = lstatSync(current, { throwIfNoEntry: false })
    if (!stat) return current
    if (!stat.isSymbolicLink()) return existsSync(current) ? realpathSync(current) : current
    const parent = dirname(current)
    const resolvedParent = existsSync(parent) ? realpathSync(parent) : parent
    current = resolve(resolvedParent, readlinkSync(current))
  }
  throw new Error(`符号链接层级过深或存在循环：${path}`)
}

/** 原子替换文本文件；保留已有文件权限，并避免通过符号链接替换链接本身。 */
export function writeFileAtomically(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true })
  const target = resolveAtomicWriteTarget(path)
  mkdirSync(dirname(target), { recursive: true })
  const tempPath = resolve(
    dirname(target),
    `.${basename(target)}.${process.pid}.${randomUUID()}.tmp`
  )
  try {
    writeFileSync(tempPath, content, {
      encoding: 'utf8',
      flag: 'wx',
      mode: statSync(target, { throwIfNoEntry: false })?.mode ?? 0o600
    })
    renameSync(tempPath, target)
  } finally {
    rmSync(tempPath, { force: true })
  }
}
