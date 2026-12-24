import { open } from 'node:fs/promises'
import { combineExcludePatterns, normalizeIncludePaths } from '@loci/shared'
import type { Command } from 'commander'
import { jsonOption, type OutputOptions } from '../command-runtime.js'
import { CliError } from '../errors.js'

/** 限制白名单文件与 stdin 读取上限，防止误传大文件或大管道流造成内存耗尽。 */
export const MAX_SELECT_FILE_BYTES = 2 * 1024 * 1024

export interface SelectOptions {
  select?: string[]
  selectFile?: string
  clearSelect?: boolean
}

export interface ExcludeOptions {
  exclude?: string[]
  clearExclude?: boolean
}

export interface CrawlOptions extends OutputOptions, SelectOptions, ExcludeOptions {
  wait?: boolean
  yes?: boolean
  category?: string
  version?: string
  name?: string
}

/** 收集可重复传入的单值选项（如 --select），避免变长参数吞掉位置参数。 */
export function collectOption(value: string, previous: string[] = []): string[] {
  return [...previous, value]
}

/** 校验 HTTP/HTTPS URL 语法且保留原始 `#fragment`（如 Knife4j/Swagger 深链）。 */
export function assertValidHttpUrl(input: string): string {
  const trimmed = input.trim()
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new CliError(`无效的 URL：${input}，请输入完整的 http:// 或 https:// 地址`, 2)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new CliError(`不支持的 URL 协议：${parsed.protocol}，仅支持 http:// 与 https://`, 2)
  }
  return trimmed
}

function assertSelectSizeWithinLimit(size: number, label: string): void {
  if (size > MAX_SELECT_FILE_BYTES) {
    throw new CliError(
      `白名单${label}超过上限（最大 ${MAX_SELECT_FILE_BYTES / 1024 / 1024} MiB），请精简筛选列表`,
      2
    )
  }
}

/** 读取 stdin 全部 UTF-8 文本（带字节上限），用于 `--select-file -`。 */
async function readStdinText(): Promise<string> {
  if (process.stdin.isTTY) {
    throw new CliError('使用 --select-file - 时请通过管道或重定向传入白名单列表', 2)
  }
  const chunks: Buffer[] = []
  let totalBytes = 0
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    totalBytes += buffer.byteLength
    assertSelectSizeWithinLimit(totalBytes, '输入')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** 通过文件句柄校验类型并按字节上限读取，避免 stat/read TOCTOU 与大文件 OOM。 */
async function readSelectFileText(filePath: string): Promise<string> {
  let handle
  try {
    handle = await open(filePath, 'r')
  } catch {
    throw new CliError(`无法读取白名单文件：${filePath}（请确认文件路径存在且可读）`, 2)
  }
  try {
    const info = await handle.stat()
    if (!info.isFile()) {
      throw new CliError(`白名单路径不是普通文件：${filePath}`, 2)
    }
    assertSelectSizeWithinLimit(info.size, `文件 ${filePath} `)
    const chunks: Buffer[] = []
    const chunkSize = 64 * 1024
    let totalBytes = 0
    while (totalBytes <= MAX_SELECT_FILE_BYTES) {
      const remaining = MAX_SELECT_FILE_BYTES + 1 - totalBytes
      const chunk = Buffer.alloc(Math.min(chunkSize, remaining))
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null)
      if (!bytesRead) break
      totalBytes += bytesRead
      assertSelectSizeWithinLimit(totalBytes, `文件 ${filePath} `)
      chunks.push(chunk.subarray(0, bytesRead))
    }
    return Buffer.concat(chunks).toString('utf8')
  } catch (error) {
    if (error instanceof CliError) throw error
    throw new CliError(`无法读取白名单文件：${filePath}（请确认文件路径存在且可读）`, 2)
  } finally {
    await handle.close()
  }
}

function parseSelectFileLines(content: string): string[] {
  return content
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
}

/**
 * 解析声明式白名单筛选参数：
 * - `--clear-select` 返回 `null`（明确清空已有白名单，恢复全量）；
 * - 未传任何筛选参数返回 `undefined`（保持原值不变）；
 * - 传入 `--select` / `--select-file` 返回规范化后的可读路径/Tag 数组。
 */
export async function resolveIncludePaths(
  opts: SelectOptions
): Promise<string[] | null | undefined> {
  const hasSelect = Boolean(opts.select?.length)
  const hasFile = opts.selectFile !== undefined
  if (opts.clearSelect && (hasSelect || hasFile)) {
    throw new CliError('不能同时使用 --clear-select 与 --select / --select-file', 2)
  }
  if (opts.clearSelect) return null
  if (!hasSelect && !hasFile) return undefined

  const values: string[] = [...(opts.select ?? [])]
  if (opts.selectFile !== undefined) {
    const raw =
      opts.selectFile === '-' ? await readStdinText() : await readSelectFileText(opts.selectFile)
    const fileLines = parseSelectFileLines(raw)
    if (!fileLines.length && !hasSelect) {
      throw new CliError(`白名单文件为空或仅含注释：${opts.selectFile}`, 2)
    }
    values.push(...fileLines)
  }
  return normalizeIncludePaths(values)
}

/** 拦截 `--pages` 与白名单参数冲突，避免 Agent 误以为两者会叠加生效。 */
export function assertNoPagesSelectConflict(hasPages: boolean, opts: SelectOptions): void {
  if (!hasPages) return
  if (opts.select?.length || opts.selectFile !== undefined || opts.clearSelect) {
    throw new CliError(
      '不能同时使用 --pages 与 --select / --select-file / --clear-select；按模块或白名单筛选请去掉 --pages，抓取指定页面或 hash 深链请仅传 --pages',
      2
    )
  }
}

/** 为支持白名单筛选的命令注册统一参数。 */
export function addSelectOptions(command: Command, includeClear = true): Command {
  const configured = command
    .option(
      '--select <value>',
      '白名单筛选（可读逻辑路径、OpenAPI Tag 或具体条目，可重复传入）',
      collectOption
    )
    .option('--select-file <file>', '从 UTF-8 文件按行读取白名单（传 - 从 stdin 读取）')
  return includeClear
    ? configured.option('--clear-select', '清空已保存的白名单，恢复全量收录')
    : configured
}

/**
 * 解析排除路径/正则参数：
 * - `--clear-exclude` 返回 `null`（清空已有排除规则）；
 * - 未传任何排除参数返回 `undefined`（保持原值不变）；
 * - 传入一条或多条 `--exclude` 时经 `combineExcludePatterns` 合成并校验正则。
 */
export function resolveExcludePathPattern(opts: ExcludeOptions): string | null | undefined {
  const hasExclude = Boolean(opts.exclude?.length)
  if (opts.clearExclude && hasExclude) {
    throw new CliError('不能同时使用 --clear-exclude 与 --exclude', 2)
  }
  if (opts.clearExclude) return null
  if (!hasExclude) return undefined
  return combineExcludePatterns(opts.exclude!)
}

/** 为支持排除路径筛选的命令注册统一参数。 */
export function addExcludeOptions(command: Command, includeClear = true): Command {
  const configured = command.option(
    '--exclude <path-or-pattern>',
    '排除路径或正则（普通 /路径 按边界匹配，可重复传入）',
    collectOption
  )
  return includeClear ? configured.option('--clear-exclude', '清空已保存的排除规则') : configured
}

/** 注册 fetch/update 共享的来源元信息与筛选参数。 */
export function addCrawlOptions(command: Command, mode: 'fetch' | 'update' = 'fetch'): Command {
  const nameHint = mode === 'fetch' ? '文档库名称（省略时自动提取真实标题）' : '更新文档库名称'
  return addExcludeOptions(
    addSelectOptions(
      jsonOption(command)
        .option('--wait', '在前台等待抓取完成并显示进度')
        .option('--yes', '确认可能裁剪已有正文的配置变更')
        .option('--category <name>', '文档库分类，新分类将自动创建')
        .option('--version <ver>', '文档库版本')
        .option('--name <name>', nameHint)
    )
  )
}

/** 构造可传给 createSource / patchSource 的增量配置对象。 */
export async function buildSourcePatch(opts: CrawlOptions) {
  const excludePathPattern = resolveExcludePathPattern(opts)
  const includePaths = await resolveIncludePaths(opts)
  return {
    ...(opts.category !== undefined && { category: opts.category.trim() || null }),
    ...(opts.version !== undefined && { version: opts.version.trim() || null }),
    ...(opts.name !== undefined && { name: opts.name }),
    ...(includePaths !== undefined && { includePaths }),
    ...(excludePathPattern !== undefined && { excludePathPattern })
  }
}
