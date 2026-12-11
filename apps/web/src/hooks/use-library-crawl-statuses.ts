import { useEffect } from 'react'
import {
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseQueryResult
} from '@tanstack/react-query'
import type { LibraryCrawlStatus } from '@loci/shared'
import { listLibraryCrawlStatuses } from '@/api/libraries'

export interface TrackedCrawlRun {
  runId: string
  status: LibraryCrawlStatus['status']
}

const snapshotsByClient = new WeakMap<QueryClient, Map<string, TrackedCrawlRun>>()

/**
 * 对比前后两次抓取状态快照，识别从 running 进入终态（或轮询间隙已完成的新运行）的文档库 ID：
 * - 首次加载（previous === null）仅记录当前基线，不触发冗余失效；
 * - 任一 running 任务进入 completed / completed_with_errors / failed / cancelled 或切换 runId 时触发失效；
 * - 新建/更新后在单次轮询间隔内极速进入终态的任务同样触发失效，避免卡片停留在「0 页」。
 */
export function detectCompletedCrawlTransitions(
  previous: ReadonlyMap<string, TrackedCrawlRun> | null,
  current: readonly LibraryCrawlStatus[]
): {
  nextSnapshot: Map<string, TrackedCrawlRun>
  completedLibraryIds: string[]
} {
  const nextSnapshot = new Map<string, TrackedCrawlRun>()
  for (const item of current) {
    nextSnapshot.set(item.libraryId, { runId: item.runId, status: item.status })
  }
  if (previous === null) {
    return { nextSnapshot, completedLibraryIds: [] }
  }

  const completed = new Set<string>()
  for (const [libraryId, prev] of previous) {
    if (prev.status !== 'running') continue
    const now = nextSnapshot.get(libraryId)
    if (!now || now.status !== 'running' || now.runId !== prev.runId) {
      completed.add(libraryId)
    }
  }
  for (const item of current) {
    if (item.status === 'running') continue
    const prev = previous.get(item.libraryId)
    if (!prev || prev.runId !== item.runId) {
      completed.add(item.libraryId)
    }
  }

  return {
    nextSnapshot,
    completedLibraryIds: Array.from(completed)
  }
}

/** 同步 QueryClient 级别的抓取运行快照，并在检测到任务收口时自动失效文档与库缓存。 */
export function syncCrawlCompletionInvalidations(
  client: QueryClient,
  statuses: readonly LibraryCrawlStatus[]
): string[] {
  const previous = snapshotsByClient.get(client) ?? null
  const { nextSnapshot, completedLibraryIds } = detectCompletedCrawlTransitions(previous, statuses)
  snapshotsByClient.set(client, nextSnapshot)

  if (completedLibraryIds.length > 0) {
    void client.invalidateQueries({ queryKey: ['libraries'] })
    void client.invalidateQueries({ queryKey: ['library-tree'] })
    void client.invalidateQueries({ queryKey: ['library-file'] })
    void client.invalidateQueries({ queryKey: ['library-multi-files'] })
  }

  return completedLibraryIds
}

/** 轮询跨进程抓取状态，并在任务进入终态后自动刷新文档库卡片、目录树与阅读正文。 */
export function useLibraryCrawlStatuses(): UseQueryResult<LibraryCrawlStatus[], Error> {
  const client = useQueryClient()
  const query = useQuery({
    queryKey: ['library-crawl-statuses'],
    queryFn: listLibraryCrawlStatuses,
    refetchInterval: (queryState) => {
      const hasRunning = (queryState.state.data ?? []).some((item) => item.status === 'running')
      return hasRunning ? 2000 : 10_000
    }
  })

  useEffect(() => {
    if (!query.data) return
    syncCrawlCompletionInvalidations(client, query.data)
  }, [client, query.data])

  return query
}
