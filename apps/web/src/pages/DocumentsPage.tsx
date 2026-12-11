import { useQuery } from '@tanstack/react-query'
import { listLibraries } from '@/api/libraries'
import { AsyncState } from '@/components/AsyncState'
import { useLibraryCrawlStatuses } from '@/hooks/use-library-crawl-statuses'
import { findRelatedVersionLibraries } from '@/pages/documents/library-filter'
import { LibraryBrowserWorkspace } from '@/pages/documents/LibraryBrowserWorkspace'
import { LocalLibraryCards } from '@/pages/documents/LocalLibraryCards'
import { useDocumentRoute } from '@/pages/documents/use-document-route'

/** 知识管理主页面：文档库概览看板、卡片列表管理与目录阅读工作台。 */
export function DocumentsPage(): React.JSX.Element {
  const { state, selectSource, selectDocument, forgetDocument } = useDocumentRoute()

  const libraries = useQuery({
    queryKey: ['libraries'],
    queryFn: () => listLibraries()
  })

  const crawlStatuses = useLibraryCrawlStatuses()

  const allLibraries = libraries.data ?? []
  const allCrawlStatuses = crawlStatuses.data ?? []
  const selected = allLibraries.find((lib) => lib.id === state.sourceId)
  const selectedCrawl = selected
    ? allCrawlStatuses.find((item) => item.libraryId === selected.id)
    : undefined
  const versionSiblings = selected ? findRelatedVersionLibraries(allLibraries, selected) : []

  return (
    <AsyncState
      loading={libraries.isLoading}
      error={libraries.error}
      onRetry={() => void libraries.refetch()}
    >
      {selected ? (
        <LibraryBrowserWorkspace
          key={selected.id}
          libraryId={selected.id}
          title={selected.name}
          category={selected.category}
          version={selected.version}
          readOnly={selected.readOnly}
          isCrawling={selectedCrawl?.status === 'running'}
          versionOptions={versionSiblings}
          fileId={state.documentId}
          onSelectFile={selectDocument}
          onForgetFile={forgetDocument}
          onSelectVersion={selectSource}
          onBack={() => selectSource('')}
        />
      ) : (
        <LocalLibraryCards
          libraries={allLibraries}
          crawlStatuses={allCrawlStatuses}
          onSelect={selectSource}
        />
      )}
    </AsyncState>
  )
}
