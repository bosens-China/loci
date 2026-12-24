import type {
  DocumentSource,
  ForegroundCrawlState,
  LibraryCrawlStatus,
  LibraryFilters,
  LibrarySummary,
  UpdateSourceInput
} from '@loci/shared'
import { request } from './client'

/** 查询所有本地文档库，可选 query 按名字、ID 或 URL 匹配。 */
export const listLibraries = async (
  filters?: LibraryFilters | string
): Promise<LibrarySummary[]> => {
  const { data } = await request.get<LibrarySummary[]>('/api/libraries', {
    params: typeof filters === 'string' ? { query: filters } : filters
  })
  return data
}

/** 更新文档库元信息（名称、分类、版本），其余采集字段由调用方原样保留。 */
export const updateLibrary = async (
  id: string,
  input: UpdateSourceInput
): Promise<DocumentSource> => {
  const { data } = await request.put<DocumentSource>(
    `/api/libraries/${encodeURIComponent(id)}`,
    input
  )
  return data
}

/** 删除指定文档库。 */
export const deleteLibrary = async (id: string): Promise<{ deleted: boolean }> => {
  const { data } = await request.delete<{ deleted: boolean }>(
    `/api/libraries/${encodeURIComponent(id)}`
  )
  return data
}

/** 触发已有文档库的刷新抓取。 */
export const syncLibrary = async (id: string): Promise<ForegroundCrawlState> => {
  const { data } = await request.post<ForegroundCrawlState>(
    `/api/libraries/${encodeURIComponent(id)}/sync`
  )
  return data
}

/** 查询所有库的最新抓取记录（跨进程持久化状态）。 */
export const listLibraryCrawlStatuses = async (): Promise<LibraryCrawlStatus[]> => {
  const { data } = await request.get<LibraryCrawlStatus[]>('/api/libraries/crawl-status')
  return data
}

/** 取消正在运行的抓取任务。 */
export const cancelLibraryCrawl = async (id: string): Promise<ForegroundCrawlState | null> => {
  const { data } = await request.post<ForegroundCrawlState | null>(
    `/api/libraries/${encodeURIComponent(id)}/crawl/cancel`
  )
  return data
}
