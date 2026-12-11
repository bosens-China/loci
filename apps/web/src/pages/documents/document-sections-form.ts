import type { DocumentSectionDetail, EditDocumentSectionInput } from '@loci/shared'

export interface SectionPreviewState {
  id: string
  body: string
}

/** 渲染小节层级标签：首个标题前的 level === 0 正文展示为「引言」而非 H0。 */
export function formatSectionLevelLabel(level: number): string {
  return level === 0 ? '引言' : `H${level}`
}

/** 生成新增小节请求参数，携带最新文档版本号。 */
export function createSectionAddInput(
  values: { heading: string; level?: number | null; content?: string },
  expectedUpdatedAt?: string
): EditDocumentSectionInput {
  return {
    action: 'add',
    heading: values.heading.trim(),
    ...(typeof values.level === 'number' ? { level: values.level } : {}),
    content: values.content ?? '',
    ...(expectedUpdatedAt ? { expectedUpdatedAt } : {})
  }
}

/**
 * 生成修改小节请求参数，使用纯正文 body 并携带对应小节版本号。
 * 引言小节（level === 0）无 Markdown 标题行，必须省略 heading 与 level 以满足接口契约。
 */
export function createSectionUpdateInput(
  section: DocumentSectionDetail,
  values: { heading?: string; level?: number | null; content?: string }
): EditDocumentSectionInput {
  if (section.level === 0) {
    return {
      action: 'update',
      sectionId: section.id,
      content: values.content ?? '',
      expectedUpdatedAt: section.updatedAt
    }
  }
  return {
    action: 'update',
    sectionId: section.id,
    heading: (values.heading ?? '').trim(),
    ...(typeof values.level === 'number' ? { level: values.level } : {}),
    content: values.content ?? '',
    expectedUpdatedAt: section.updatedAt
  }
}

/** 生成删除小节请求参数，携带版本号防止过期误删。 */
export function createSectionDeleteInput(section: DocumentSectionDetail): EditDocumentSectionInput {
  return {
    action: 'delete',
    sectionId: section.id,
    expectedUpdatedAt: section.updatedAt
  }
}

/**
 * 小节增删改导致位置 ID 或正文变化后，同步刷新或清空当前打开的小节预览：
 * - 被预览小节被删除或结构拆分时清空预览；
 * - 被预览小节正文被修改时刷新为最新 body；
 * - 前置小节被删除导致位置 ID 前移时对齐到对应新位置，避免串行错位预览。
 */
export function resolveNextSectionPreview(
  previous: SectionPreviewState | null,
  action: EditDocumentSectionInput['action'],
  targetSectionId: string | undefined,
  previousSections: readonly DocumentSectionDetail[],
  nextSections: readonly DocumentSectionDetail[]
): SectionPreviewState | null {
  if (!previous) return null
  const prevIndex = previousSections.findIndex((item) => item.id === previous.id)
  const targetIndex = targetSectionId
    ? previousSections.findIndex((item) => item.id === targetSectionId)
    : -1

  if (action === 'delete') {
    if (targetSectionId === previous.id) return null
    if (prevIndex !== -1 && targetIndex !== -1 && targetIndex < prevIndex) {
      const shifted = nextSections[prevIndex - 1]
      return shifted ? { id: shifted.id, body: shifted.body } : null
    }
    const current = nextSections.find((item) => item.id === previous.id)
    return current ? { id: current.id, body: current.body } : null
  }

  if (action === 'update') {
    if (nextSections.length !== previousSections.length) return null
    const updated = nextSections.find((item) => item.id === previous.id)
    return updated ? { id: updated.id, body: updated.body } : null
  }

  // add 操作：若在被预览小节之前插入了新小节，按新增偏移对齐
  if (
    targetSectionId !== undefined &&
    prevIndex !== -1 &&
    targetIndex !== -1 &&
    targetIndex < prevIndex
  ) {
    const delta = nextSections.length - previousSections.length
    const shifted = delta >= 0 ? nextSections[prevIndex + delta] : undefined
    return shifted ? { id: shifted.id, body: shifted.body } : null
  }
  const kept = nextSections.find((item) => item.id === previous.id)
  return kept ? { id: kept.id, body: kept.body } : null
}
