import { randomUUID } from 'node:crypto'
import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'

export interface MaintenanceLockOperation {
  id: string
  hash: string
}

export type LockPurpose = 'crawl' | 'edit'

export interface LockRecord {
  pid: number
  owner: string
  startedAt: string
  crawlRunId?: string
  purpose?: LockPurpose
  maintenanceOperation?: MaintenanceLockOperation
}

interface StoredLockRecord extends LockRecord {
  token?: string
  backupImport?: MaintenanceLockOperation
}

export interface RuntimeLock {
  path: string
  release: () => void
}

export class CrawlCancelledError extends Error {
  constructor() {
    super('抓取已取消')
    this.name = 'CrawlCancelledError'
  }
}

export class RuntimeLockedError extends Error {
  constructor(
    message: string,
    readonly record: LockRecord | null,
    readonly key?: string
  ) {
    super(message)
    this.name = 'RuntimeLockedError'
  }
}

export function isEditRuntimeLock(record: LockRecord | null | undefined): boolean {
  return record?.purpose === 'edit'
}

/** 只返回真正处于抓取中的来源锁，忽略短暂占用同一锁键的文档或配置编辑锁。 */
export function readCrawlRuntimeLock(dataDir: string, sourceId: string): LockRecord | null {
  const record = readRuntimeLock(dataDir, `crawl-${sourceId}`)
  return record && !isEditRuntimeLock(record) ? record : null
}

/** 文件锁让前台 Web 与 CLI 对同一资源的写入进行跨进程仲裁。 */
export function acquireRuntimeLock(
  dataDir: string,
  key: string,
  owner: string,
  crawlRunId?: string,
  maintenanceOperation?: MaintenanceLockOperation,
  purpose?: LockPurpose
): RuntimeLock {
  const lockDir = join(dataDir, 'locks')
  mkdirSync(lockDir, { recursive: true })
  const path = join(lockDir, `${safeKey(key)}.lock`)

  const token = randomUUID()
  const temporaryPath = join(lockDir, `.${token}.tmp`)
  const record: StoredLockRecord = {
    pid: process.pid,
    owner,
    crawlRunId,
    purpose,
    maintenanceOperation,
    startedAt: new Date().toISOString(),
    token
  }
  try {
    // 完整写入后再以硬链接原子发布，读取方永远不会看到初始化中的空锁。
    writeFileSync(temporaryPath, JSON.stringify(record), { flag: 'wx', mode: 0o600 })
    withLockMutation(path, () => {
      const current = readRuntimeLock(dataDir, key)
      if (current) throw new RuntimeLockedError(`操作正在由${current.owner}执行`, current, key)
      removeCancelRequest(path)
      if (existsSync(path)) unlinkSync(path)
      try {
        linkSync(temporaryPath, path)
      } catch (error) {
        if (!isExistingFileError(error)) throw error
        throw new RuntimeLockedError('操作已被其他 Loci 进程占用', readLock(path), key)
      }
    })
  } finally {
    if (existsSync(temporaryPath)) unlinkSync(temporaryPath)
  }
  let released = false
  return {
    path,
    release: () => {
      if (released) return
      withLockMutation(path, () => {
        if (readLock(path)?.token === token) {
          removeCancelRequest(path)
          unlinkSync(path)
        }
      })
      released = true
    }
  }
}

/** 独立于主库的短事务串行化锁的替换与释放，防止多个回收者误删新锁。
 * 这里只使用 BEGIN IMMEDIATE 的跨进程互斥语义，不存放业务数据或参与主库迁移。
 */
function withLockMutation<T>(path: string, action: () => T): T {
  const database = new DatabaseSync(join(dirname(path), '.mutex.sqlite'), { timeout: 5000 })
  try {
    database.exec('BEGIN IMMEDIATE')
    try {
      return action()
    } finally {
      database.exec('ROLLBACK')
    }
  } finally {
    database.close()
  }
}

function assertNoBlockingLock(dataDir: string, key: string, maintenance: boolean): void {
  const active = readRuntimeLock(dataDir, key)
  if (!active) return
  throw new RuntimeLockedError(
    maintenance ? `数据库正在由${active.owner}维护` : `操作正在由${active.owner}执行`,
    active
  )
}

function acquireCheckedLock(
  dataDir: string,
  key: string,
  owner: string,
  options: { crawlRunId?: string; purpose?: LockPurpose; checkBrowser?: boolean } = {}
): RuntimeLock {
  assertNoBlockingLock(dataDir, 'maintenance', true)
  if (options.checkBrowser) assertNoBlockingLock(dataDir, 'browser-uninstall', false)
  const lock = acquireRuntimeLock(
    dataDir,
    key,
    owner,
    options.crawlRunId,
    undefined,
    options.purpose
  )
  try {
    assertNoBlockingLock(dataDir, 'maintenance', true)
    if (options.checkBrowser) assertNoBlockingLock(dataDir, 'browser-uninstall', false)
    return lock
  } catch (error) {
    lock.release()
    throw error
  }
}

/** 获取抓取锁，并与全库维护锁及浏览器卸载锁进行双向检查，避免启动瞬间的竞态。 */
export function acquireCrawlRuntimeLock(
  dataDir: string,
  sourceId: string,
  owner: string,
  crawlRunId?: string
): RuntimeLock {
  return acquireCheckedLock(dataDir, `crawl-${sourceId}`, owner, {
    crawlRunId,
    purpose: 'crawl',
    checkBrowser: true
  })
}

/** 获取文档库编辑锁：与同库抓取及全库维护互斥，但标记为 edit 以免被识别为在途抓取。 */
export function acquireSourceEditRuntimeLock(
  dataDir: string,
  sourceId: string,
  owner: string
): RuntimeLock {
  return acquireCheckedLock(dataDir, `crawl-${sourceId}`, owner, { purpose: 'edit' })
}

/** 获取会修改主数据库的资源锁，并与全库维护锁双向仲裁。 */
export function acquireDatabaseWriteRuntimeLock(
  dataDir: string,
  key: string,
  owner: string
): RuntimeLock {
  return acquireCheckedLock(dataDir, key, owner)
}

/** 获取全库维护锁；抓取锁若在竞争窗口中出现，维护操作会主动让出。 */
export function acquireMaintenanceRuntimeLock(
  dataDir: string,
  owner: string,
  maintenanceOperation?: MaintenanceLockOperation
): RuntimeLock {
  const lock = acquireRuntimeLock(dataDir, 'maintenance', owner, undefined, maintenanceOperation)
  try {
    if (!hasActiveDatabaseWriteLocks(dataDir)) return lock
    throw new RuntimeLockedError('仍有文档源或云端副本正在同步，请等待完成后重试', null)
  } catch (error) {
    lock.release()
    throw error
  }
}

export function readRuntimeLock(dataDir: string, key: string): LockRecord | null {
  const path = join(dataDir, 'locks', `${safeKey(key)}.lock`)
  const record = readLock(path)
  if (!record && existsSync(path)) {
    throw new RuntimeLockedError('锁信息尚未就绪或已损坏，请等待持有进程退出后检查锁文件', null)
  }
  return record && isProcessAlive(record.pid) ? record : null
}

export function hasActiveCrawlLocks(dataDir: string): boolean {
  return hasActiveLocks(
    dataDir,
    (file) => file.startsWith('crawl-'),
    (record) => !isEditRuntimeLock(record)
  )
}

export function hasActiveDatabaseWriteLocks(dataDir: string): boolean {
  return hasActiveLocks(
    dataDir,
    (file) => file.startsWith('crawl-') || file.startsWith('write-') || file.startsWith('cloud-')
  )
}

function hasActiveLocks(
  dataDir: string,
  matches: (file: string) => boolean,
  predicate: (record: LockRecord) => boolean = () => true
): boolean {
  try {
    return readdirSync(join(dataDir, 'locks'))
      .filter((file) => matches(file) && file.endsWith('.lock'))
      .some((file) => {
        const record = readRuntimeLock(dataDir, file.slice(0, -'.lock'.length))
        return Boolean(record && predicate(record))
      })
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false
    throw error
  }
}

function readLock(path: string): StoredLockRecord | null {
  if (!existsSync(path)) return null
  try {
    const value = JSON.parse(readFileSync(path, 'utf8')) as Partial<StoredLockRecord>
    const operation = value.maintenanceOperation ?? value.backupImport
    const purpose =
      value.purpose === 'edit' || value.purpose === 'crawl' ? value.purpose : undefined
    return typeof value.pid === 'number' && typeof value.owner === 'string'
      ? {
          pid: value.pid,
          owner: value.owner,
          startedAt: value.startedAt ?? '',
          token: value.token,
          crawlRunId: value.crawlRunId,
          purpose,
          maintenanceOperation: operation?.id && operation.hash ? operation : undefined
        }
      : null
  } catch {
    return null
  }
}

function removeCancelRequest(path: string): void {
  for (const suffix of ['.cancel', '.ack']) {
    if (existsSync(path + suffix)) unlinkSync(path + suffix)
  }
}

/** 同步写入绑定运行 ID 的跨进程取消标记，供 HTTP 同步取消路由与 CLI 取消命令复用。 */
export function writeCrawlCancelMarker(
  dataDir: string,
  sourceId: string,
  runId: string
): string | null {
  const path = join(dataDir, 'locks', `${safeKey(`crawl-${sourceId}`)}.lock`)
  const nonce = randomUUID()
  let written = false
  withLockMutation(path, () => {
    if (readCrawlRuntimeLock(dataDir, sourceId)?.crawlRunId === runId) {
      writeFileSync(`${path}.cancel`, nonce, { mode: 0o600 })
      written = true
    }
  })
  return written ? nonce : null
}

/** 将取消绑定到运行 ID。只有对本次随机请求给出回执的专属进程才接收 SIGTERM，避免旧锁指向系统复用的 PID。 */
export async function requestCrawlCancellation(
  dataDir: string,
  sourceId: string,
  runId: string,
  existingNonce?: string
): Promise<void> {
  const path = join(dataDir, 'locks', `${safeKey(`crawl-${sourceId}`)}.lock`)
  const nonce = existingNonce ?? writeCrawlCancelMarker(dataDir, sourceId, runId)
  if (!nonce) return
  const deadline = Date.now() + 15_000
  let signalled = false
  while (readCrawlRuntimeLock(dataDir, sourceId)?.crawlRunId === runId) {
    if (!signalled && existsSync(`${path}.ack`)) {
      withLockMutation(path, () => {
        const holder = readCrawlRuntimeLock(dataDir, sourceId)
        if (
          holder?.crawlRunId !== runId ||
          !existsSync(`${path}.ack`) ||
          readFileSync(`${path}.ack`, 'utf8') !== nonce
        )
          return
        try {
          process.kill(holder.pid, 'SIGTERM')
        } catch (error) {
          if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) throw error
        }
        signalled = true
      })
    }
    if (Date.now() >= deadline) throw new Error('等待抓取取消并释放文档库锁超时')
    await delay(40)
  }
}

/** 共享宿主与 Windows 使用库级取消信号，专属 POSIX 进程通过回执确认自己的身份。 */
export function acquireRunningCrawl(
  dataDir: string,
  sourceId: string,
  owner: string,
  signal?: AbortSignal,
  detached = false
) {
  const runId = randomUUID()
  const lock = acquireCrawlRuntimeLock(dataDir, sourceId, owner, runId)
  const controller = new AbortController()
  let fallback: NodeJS.Timeout | undefined
  const cancel = () => controller.abort(new CrawlCancelledError())
  const timer = setInterval(() => {
    if (!existsSync(`${lock.path}.cancel`)) return
    clearInterval(timer)
    if (!detached || process.platform === 'win32') return cancel()
    fallback = setTimeout(cancel, 500)
    writeFileSync(`${lock.path}.ack`, readFileSync(`${lock.path}.cancel`, 'utf8'), { mode: 0o600 })
  }, 100)
  timer.unref()
  return {
    runId,
    signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
    release() {
      clearInterval(timer)
      clearTimeout(fallback)
      lock.release()
    }
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return !(error instanceof Error && 'code' in error && error.code === 'ESRCH')
  }
}

function safeKey(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '_')
}

function isExistingFileError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'EEXIST'
}
