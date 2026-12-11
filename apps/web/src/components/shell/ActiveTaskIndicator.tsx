import { useMemo } from 'react'
import { SyncOutlined } from '@ant-design/icons'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Badge, Button, Popover, Progress, Typography } from 'antd'
import { listLibraries } from '@/api/libraries'
import { useLibraryCrawlStatuses } from '@/hooks/use-library-crawl-statuses'

/** 顶栏活动抓取指示器：有抓取运行时展示旋转图标与进度浮层，无任务时隐藏保持顶栏清爽。 */
export function ActiveTaskIndicator(): React.JSX.Element | null {
  const query = useLibraryCrawlStatuses()

  const activeCrawls = useMemo(
    () => (query.data ?? []).filter((item) => item.status === 'running'),
    [query.data]
  )
  const count = activeCrawls.length

  // 优先复用 ['libraries'] 缓存中的可读名称；仅当存在运行中任务且尚未缓存时按需拉取
  const librariesQuery = useQuery({
    queryKey: ['libraries'],
    queryFn: () => listLibraries(),
    enabled: count > 0
  })

  const libraryNameMap = useMemo(() => {
    const map = new Map<string, string>()
    for (const lib of librariesQuery.data ?? []) {
      map.set(lib.id, lib.name)
    }
    return map
  }, [librariesQuery.data])

  if (count === 0) return null

  const popoverContent = (
    <div className="w-72 space-y-3 py-1">
      <div className="flex items-center justify-between border-b border-[var(--ant-color-border-secondary)] pb-2">
        <Typography.Text strong className="text-xs">
          正在抓取 ({count})
        </Typography.Text>
        <Link to="/documents" className="text-xs text-[var(--ant-color-primary)]">
          查看文档库
        </Link>
      </div>
      <div className="max-h-64 space-y-3 overflow-y-auto">
        {activeCrawls.map((item) => {
          const progress = item.progress
          const discovered = progress?.discovered ?? 0
          const processed = progress?.processed ?? 0
          const percent =
            discovered > 0 ? Math.min(100, Math.round((processed / discovered) * 100)) : 0
          const displayName = libraryNameMap.get(item.libraryId) ?? item.libraryId
          return (
            <div key={item.libraryId} className="space-y-1 text-xs">
              <div className="flex items-center justify-between gap-2">
                <Link
                  to="/documents"
                  search={{ source: item.libraryId }}
                  className="max-w-44 truncate font-medium text-[var(--ant-color-text)] hover:text-[var(--ant-color-primary)]"
                >
                  {displayName}
                </Link>
                <span className="font-mono text-[11px] text-[var(--ant-color-text-secondary)]">
                  {processed}/{discovered || '?'}
                </span>
              </div>
              <Progress percent={percent} size="small" status="active" />
              {progress?.currentUrl && (
                <div className="truncate font-mono text-[10px] text-[var(--ant-color-text-tertiary)]">
                  {progress.currentUrl}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )

  return (
    <Popover content={popoverContent} trigger={['hover', 'click']} placement="bottomRight" arrow>
      <Link to="/documents" search={{ source: activeCrawls[0]!.libraryId }}>
        <Button
          type="text"
          className="flex h-8 w-8 items-center justify-center p-0 text-[var(--ant-color-text-secondary)] hover:text-[var(--ant-color-text)]"
          aria-label="查看进行中的抓取"
        >
          <Badge count={count} size="small" offset={[4, -2]}>
            <SyncOutlined spin className="text-sm text-[var(--ant-color-primary)]" />
          </Badge>
        </Button>
      </Link>
    </Popover>
  )
}
