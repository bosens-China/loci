import {
  collectArchiveStream,
  createZipArchive,
  readArchiveJson,
  requireArchiveFile,
  sha256
} from '@loci/core'
import { fromBufferPromise } from 'yauzl'
import { z } from 'zod'
import { parseLociBackup, type LociBackup } from './database-backup-schema.js'
import { readRuntimeVersion } from './update-check.js'

export const MAX_BACKUP_ARCHIVE_BYTES = 512 * 1024 * 1024
export const MAX_BACKUP_UNCOMPRESSED_BYTES = 512 * 1024 * 1024
export const MAX_BACKUP_ARCHIVE_ENTRIES = 32

export interface BackupArchiveLimits {
  maxArchiveBytes?: number
  maxUncompressedBytes?: number
  maxEntries?: number
}

const DATA_FILES = [
  ['categories.json', 'categories'],
  ['sources.json', 'sources'],
  ['documents.json', 'documents'],
  ['explicit-page-targets.json', 'explicitPageTargets'],
  ['crawl-runs.json', 'crawlRuns'],
  ['crawl-failures.json', 'crawlFailures'],
  ['hostname-policies.json', 'hostnameCrawlPolicies'],
  ['settings.json', 'settings']
] as const

const indexSchema = z.object({
  format: z.literal('loci-backup-zip'),
  version: z.literal(2),
  appVersion: z.string(),
  schemaVersion: z.number().int().positive(),
  scope: z.enum(['all', 'filtered']).default('all'),
  exportedAt: z.string().datetime(),
  files: z.array(
    z.object({
      path: z.string(),
      bytes: z.number().int().nonnegative(),
      records: z.number().int().nonnegative(),
      sha256: z.string().regex(/^[a-f0-9]{64}$/u)
    })
  )
})

export interface BackupArchivePreview {
  backup: LociBackup
  sources: number
  documents: number
}

/** ZIP 中每个稳定数据域独立校验；index.json 是导入的唯一文件清单。 */
export async function createBackupArchive(
  backup: LociBackup,
  schemaVersion: number
): Promise<Buffer> {
  const entries = DATA_FILES.filter(([, key]) => {
    if (backup.scope === 'filtered' && (key === 'settings' || key === 'hostnameCrawlPolicies'))
      return false
    return key !== 'categories' || schemaVersion >= 21 || backup.data.categories !== undefined
  }).map(([path, key]) => {
    const value = backup.data[key] ?? []
    const buffer = Buffer.from(JSON.stringify(value), 'utf8')
    return {
      path,
      buffer,
      records: Array.isArray(value) ? value.length : 1,
      bytes: buffer.length,
      sha256: sha256(buffer)
    }
  })
  const index = Buffer.from(
    JSON.stringify({
      format: 'loci-backup-zip',
      version: 2,
      appVersion: readRuntimeVersion(),
      schemaVersion,
      scope: backup.scope,
      exportedAt: backup.exportedAt,
      files: entries.map(({ path, records, bytes, sha256 }) => ({
        path,
        records,
        bytes,
        sha256
      }))
    }),
    'utf8'
  )
  const mtime = new Date(backup.exportedAt)
  return createZipArchive([
    { path: 'index.json', buffer: index, mtime },
    ...entries.map((entry) => ({ path: entry.path, buffer: entry.buffer, mtime }))
  ])
}

export async function parseBackupArchive(
  buffer: Buffer,
  limits: BackupArchiveLimits = {}
): Promise<BackupArchivePreview> {
  const maxArchiveBytes = limits.maxArchiveBytes ?? MAX_BACKUP_ARCHIVE_BYTES
  const maxUncompressedBytes = limits.maxUncompressedBytes ?? MAX_BACKUP_UNCOMPRESSED_BYTES
  const maxEntries = limits.maxEntries ?? MAX_BACKUP_ARCHIVE_ENTRIES
  if (buffer.length > maxArchiveBytes) throw new Error('备份归档文件过大')
  const zip = await fromBufferPromise(buffer, {
    lazyEntries: true,
    validateEntrySizes: true,
    strictFileNames: true
  })
  const files = new Map<string, Buffer>()
  try {
    if (zip.entryCount > maxEntries) throw new Error('备份归档条目数量超出上限')
    let entries = 0
    let totalBytes = 0
    for await (const entry of zip.eachEntry()) {
      if (++entries > maxEntries) throw new Error('备份归档条目数量超出上限')
      validateEntryName(entry.fileName)
      if (entry.fileName.endsWith('/')) continue
      if (files.has(entry.fileName)) throw new Error(`备份归档包含重复文件：${entry.fileName}`)
      const remainingBytes = maxUncompressedBytes - totalBytes
      if (entry.uncompressedSize > remainingBytes) throw new Error('备份归档解压后过大')
      const content = await collectArchiveStream(
        await zip.openReadStreamPromise(entry),
        remainingBytes,
        '备份归档解压后过大'
      )
      totalBytes += content.length
      files.set(entry.fileName, content)
    }
  } finally {
    if (zip.isOpen) zip.close()
  }
  const index = indexSchema.parse(
    readArchiveJson(
      requireArchiveFile(files, 'index.json', '备份归档缺少文件：index.json'),
      '备份归档包含无效 JSON'
    )
  )
  const listed = new Set(index.files.map((item) => item.path))
  for (const [path] of DATA_FILES) {
    if (
      index.scope === 'filtered' &&
      (path === 'settings.json' || path === 'hostname-policies.json')
    )
      continue
    if (path === 'categories.json' && index.schemaVersion < 21) continue
    if (!listed.has(path)) throw new Error(`备份索引缺少数据文件：${path}`)
  }
  if (files.size !== index.files.length + 1) throw new Error('备份归档包含索引外文件')

  const data: Record<string, unknown> = {}
  for (const item of index.files) {
    const content = requireArchiveFile(files, item.path, `备份归档缺少文件：${item.path}`)
    if (content.length !== item.bytes || sha256(content) !== item.sha256) {
      throw new Error(`备份文件校验失败：${item.path}`)
    }
    const key = DATA_FILES.find(([path]) => path === item.path)?.[1]
    // 老版本 ZIP 包含操作日志，仍验证其摘要并跳过已下线的数据域。
    if (item.path === 'operation-logs.json') continue
    if (!key) throw new Error(`备份索引包含未知数据文件：${item.path}`)
    const value = readArchiveJson(content, '备份归档包含无效 JSON')
    const records = Array.isArray(value) ? value.length : 1
    if (records !== item.records) throw new Error(`备份记录数量不一致：${item.path}`)
    data[key] = value
  }
  const backup = parseLociBackup({
    format: 'loci-backup',
    version: 1,
    scope: index.scope,
    exportedAt: index.exportedAt,
    data
  })
  return {
    backup,
    sources: backup.data.sources.length,
    documents: backup.data.documents.length
  }
}

function validateEntryName(path: string): void {
  if (
    !path ||
    path.includes('\0') ||
    path.startsWith('/') ||
    path.includes('\\') ||
    path.split('/').includes('..')
  ) {
    throw new Error('备份归档包含不安全路径')
  }
}
