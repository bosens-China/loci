import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import type { LibraryCrawlStatus } from '@loci/shared'
import { syncCrawlCompletionInvalidations } from '../use-library-crawl-statuses'

function makeStatus(
  libraryId: string,
  runId: string,
  status: LibraryCrawlStatus['status']
): LibraryCrawlStatus {
  return {
    libraryId,
    runId,
    kind: 'sync',
    status,
    progress: {
      discovered: 10,
      processed: status === 'running' ? 3 : 10,
      succeeded: status === 'running' ? 3 : 10,
      failed: 0,
      currentUrl: null
    },
    startedAt: '2026-12-11T09:00:00.000Z',
    finishedAt: status === 'running' ? null : '2026-12-11T09:00:05.000Z',
    error: null
  }
}

function seedQueries(client: QueryClient): void {
  client.setQueryData(['libraries'], [{ id: 'lib-1', pageCount: 0 }])
  client.setQueryData(['library-tree', 'lib-1', []], [])
  client.setQueryData(['library-file', 'lib-1', 'doc-1'], { id: 'doc-1' })
  client.setQueryData(['library-multi-files', 'lib-1', ['doc-1']], [{ id: 'doc-1' }])
}

describe('抓取终态迁移与关联缓存自动失效', () => {
  it('首次加载历史终态或持续 running 时不误触发失效，进入终态时一次性失效全部关联查询', () => {
    const client = new QueryClient()
    seedQueries(client)

    // 1. 首次建立基线：已有历史 completed 记录不触发失效
    expect(
      syncCrawlCompletionInvalidations(client, [makeStatus('lib-old', 'run-0', 'completed')])
    ).toEqual([])
    expect(client.getQueryState(['libraries'])?.isInvalidated).toBe(false)

    // 2. 新抓取启动处于 running：不提前失效
    expect(
      syncCrawlCompletionInvalidations(client, [
        makeStatus('lib-old', 'run-0', 'completed'),
        makeStatus('lib-1', 'run-1', 'running')
      ])
    ).toEqual([])
    expect(client.getQueryState(['libraries'])?.isInvalidated).toBe(false)

    // 3. running -> completed：失效 libraries / library-tree / library-file / library-multi-files
    expect(
      syncCrawlCompletionInvalidations(client, [
        makeStatus('lib-old', 'run-0', 'completed'),
        makeStatus('lib-1', 'run-1', 'completed')
      ])
    ).toEqual(['lib-1'])
    expect(client.getQueryState(['libraries'])?.isInvalidated).toBe(true)
    expect(client.getQueryState(['library-tree', 'lib-1', []])?.isInvalidated).toBe(true)
    expect(client.getQueryState(['library-file', 'lib-1', 'doc-1'])?.isInvalidated).toBe(true)
    expect(client.getQueryState(['library-multi-files', 'lib-1', ['doc-1']])?.isInvalidated).toBe(
      true
    )

    // 4. 后续轮询同一终态 runId：不重复失效刷新后的新数据
    seedQueries(client)
    expect(
      syncCrawlCompletionInvalidations(client, [
        makeStatus('lib-old', 'run-0', 'completed'),
        makeStatus('lib-1', 'run-1', 'completed')
      ])
    ).toEqual([])
    expect(client.getQueryState(['libraries'])?.isInvalidated).toBe(false)
  })

  it.each(['completed_with_errors', 'failed', 'cancelled'] as const)(
    'running 进入 %s 终态或轮询间隙极速完成的新 runId 均触发缓存失效',
    (terminalStatus) => {
      const client = new QueryClient()
      seedQueries(client)

      syncCrawlCompletionInvalidations(client, [makeStatus('lib-1', 'run-1', 'running')])
      expect(
        syncCrawlCompletionInvalidations(client, [makeStatus('lib-1', 'run-1', terminalStatus)])
      ).toEqual(['lib-1'])
      expect(client.getQueryState(['libraries'])?.isInvalidated).toBe(true)

      // 轮询间隙内直接启动并完成的新库 / 新 runId（未曾观测到 running 中间态）
      seedQueries(client)
      expect(
        syncCrawlCompletionInvalidations(client, [
          makeStatus('lib-1', 'run-2', 'completed'),
          makeStatus('lib-fast', 'run-fast', 'completed')
        ])
      ).toEqual(['lib-1', 'lib-fast'])
      expect(client.getQueryState(['libraries'])?.isInvalidated).toBe(true)
    }
  )
})
