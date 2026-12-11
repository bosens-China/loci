import type { QueryClient } from '@tanstack/react-query'
import type { DocumentDetail, UpdateDocumentInput } from '@loci/shared'

/**
 * 比较原详情与表单输入，只提交实际修改的字段，并传入 expectedUpdatedAt。
 * 当仅修改标题时，正文字段不会被提交，避免超长正文被截断覆盖。
 */
export function calculateDocumentUpdate(
  original: DocumentDetail,
  values: { title: string; content?: string; language?: string }
): UpdateDocumentInput {
  const updateInput: UpdateDocumentInput = {
    expectedUpdatedAt: original.updatedAt
  }
  const trimmedTitle = values.title.trim()
  if (trimmedTitle !== original.title) {
    updateInput.title = trimmedTitle
  }
  const nextContent = values.content ?? ''
  if (nextContent !== original.content) {
    updateInput.content = nextContent
  }
  if (values.language && values.language !== original.language) {
    updateInput.language = values.language
  }
  return updateInput
}

/** 文档或小节增删改后统一失效关联的库摘要、目录树、多选预览与单篇详情缓存。 */
export function invalidateLibraryDocumentQueries(
  client: Pick<QueryClient, 'invalidateQueries'>,
  libraryId: string,
  docId?: string | null
): void {
  void client.invalidateQueries({ queryKey: ['libraries'] })
  void client.invalidateQueries({ queryKey: ['library-tree', libraryId] })
  void client.invalidateQueries({ queryKey: ['library-multi-files', libraryId] })
  if (docId) {
    void client.invalidateQueries({ queryKey: ['library-file', libraryId, docId] })
    void client.invalidateQueries({ queryKey: ['document-detail', docId] })
  }
}
