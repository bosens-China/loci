import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import type { DocumentDetail, DocumentSectionDetail } from '@loci/shared'
import { calculateDocumentUpdate, invalidateLibraryDocumentQueries } from '../document-edit-form'
import {
  createSectionAddInput,
  createSectionDeleteInput,
  createSectionUpdateInput,
  formatSectionLevelLabel,
  resolveNextSectionPreview
} from '../document-sections-form'

describe('文档整篇编辑与并发版本控制', () => {
  const longContent = 'A'.repeat(25000)
  const originalDoc: DocumentDetail = {
    id: 'doc-long-1',
    sourceId: 'lib-react',
    sourceName: 'React Docs',
    title: '长文档标题',
    url: 'https://react.dev/reference/long-doc',
    path: '/reference/long-doc.md',
    folder: 'reference',
    language: 'markdown',
    updatedAt: '2026-11-26T08:30:00.000Z',
    content: longContent
  }

  it('长文档只修改标题时：不会提交未改动的长正文（避免截断覆写），且附带 expectedUpdatedAt', () => {
    const patch = calculateDocumentUpdate(originalDoc, {
      title: '更新后的标题',
      content: longContent,
      language: 'markdown'
    })

    expect(patch.title).toBe('更新后的标题')
    expect(patch.content).toBeUndefined()
    expect(patch.expectedUpdatedAt).toBe('2026-11-26T08:30:00.000Z')
  })

  it('支持空正文文档重命名与清空正文保存', () => {
    const emptyDoc: DocumentDetail = { ...originalDoc, content: '' }
    const renameOnly = calculateDocumentUpdate(emptyDoc, {
      title: '空文档新标题',
      content: undefined
    })
    expect(renameOnly.title).toBe('空文档新标题')
    expect(renameOnly.content).toBeUndefined()

    const clearContent = calculateDocumentUpdate(originalDoc, {
      title: originalDoc.title,
      content: ''
    })
    expect(clearContent.content).toBe('')
  })

  it('修改正文时：提交完整正文与 expectedUpdatedAt', () => {
    const updatedContent = longContent + '\n\n追加内容'
    const patch = calculateDocumentUpdate(originalDoc, {
      title: '长文档标题',
      content: updatedContent,
      language: 'markdown'
    })

    expect(patch.title).toBeUndefined()
    expect(patch.content).toBe(updatedContent)
    expect(patch.content?.length).toBeGreaterThan(20000)
    expect(patch.expectedUpdatedAt).toBe('2026-11-26T08:30:00.000Z')
  })
})

describe('小节编辑、引言契约、预览同步与缓存失效', () => {
  const preambleSection: DocumentSectionDetail = {
    id: 'doc1:section:0',
    title: '文档标题',
    level: 0,
    startOffset: 0,
    endOffset: 24,
    charCount: 24,
    body: '首个标题前的引言段落。',
    updatedAt: '2026-11-26T09:15:00.000Z'
  }

  const mockSection: DocumentSectionDetail = {
    id: 'doc1:section:1',
    title: '基础配置',
    level: 2,
    startOffset: 25,
    endOffset: 320,
    charCount: 295,
    body: '这是该小节的纯正文内容，不包含 ## 基础配置 标题行。',
    updatedAt: '2026-11-26T09:15:00.000Z'
  }

  it('引言小节（level === 0）渲染为「引言」，编辑时省略 heading 与 level 字段避免 400', () => {
    expect(formatSectionLevelLabel(0)).toBe('引言')
    expect(formatSectionLevelLabel(2)).toBe('H2')

    const input = createSectionUpdateInput(preambleSection, {
      heading: '不应发送的标题',
      level: 0,
      content: '更新后的引言内容'
    })

    expect(input).toEqual({
      action: 'update',
      sectionId: 'doc1:section:0',
      content: '更新后的引言内容',
      expectedUpdatedAt: '2026-11-26T09:15:00.000Z'
    })
    expect('heading' in input).toBe(false)
    expect('level' in input).toBe(false)
  })

  it('支持纯标题父小节（正文为空）新增与重命名保存', () => {
    const added = createSectionAddInput(
      { heading: '父章节', level: 2, content: '' },
      '2026-11-26T09:15:00.000Z'
    )
    expect(added).toEqual({
      action: 'add',
      heading: '父章节',
      level: 2,
      content: '',
      expectedUpdatedAt: '2026-11-26T09:15:00.000Z'
    })

    const renamed = createSectionUpdateInput(
      { ...mockSection, body: '' },
      { heading: '重命名父章节', level: 2, content: undefined }
    )
    expect(renamed).toEqual({
      action: 'update',
      sectionId: 'doc1:section:1',
      heading: '重命名父章节',
      level: 2,
      content: '',
      expectedUpdatedAt: '2026-11-26T09:15:00.000Z'
    })
  })

  it('小节编辑与删除后同步刷新或清空当前预览，并处理前置删除造成的位置偏移', () => {
    const thirdSection: DocumentSectionDetail = {
      ...mockSection,
      id: 'doc1:section:2',
      title: '进阶用法',
      body: '第三节正文'
    }
    const before = [preambleSection, mockSection, thirdSection]

    // 修改正在预览的小节 -> 刷新预览正文
    const afterEdit: DocumentSectionDetail[] = [
      preambleSection,
      { ...mockSection, body: '修改后的第二节正文' },
      thirdSection
    ]
    expect(
      resolveNextSectionPreview(
        { id: 'doc1:section:1', body: mockSection.body },
        'update',
        'doc1:section:1',
        before,
        afterEdit
      )
    ).toEqual({ id: 'doc1:section:1', body: '修改后的第二节正文' })

    // 删除正在预览的小节 -> 清空预览
    const afterDeleteSelf: DocumentSectionDetail[] = [
      preambleSection,
      { ...thirdSection, id: 'doc1:section:1' }
    ]
    expect(
      resolveNextSectionPreview(
        { id: 'doc1:section:1', body: mockSection.body },
        'delete',
        'doc1:section:1',
        before,
        afterDeleteSelf
      )
    ).toBeNull()

    // 删除前置小节 -> 预览小节位置前移，仍保持预览原第三节内容
    expect(
      resolveNextSectionPreview(
        { id: 'doc1:section:2', body: thirdSection.body },
        'delete',
        'doc1:section:0',
        before,
        [
          { ...mockSection, id: 'doc1:section:0' },
          { ...thirdSection, id: 'doc1:section:1' }
        ]
      )
    ).toEqual({ id: 'doc1:section:1', body: '第三节正文' })
  })

  it('小节删除携带版本号，且文档/小节变更统一失效目录树、多选预览与库列表缓存', () => {
    const input = createSectionDeleteInput(mockSection)
    expect(input).toEqual({
      action: 'delete',
      sectionId: 'doc1:section:1',
      expectedUpdatedAt: '2026-11-26T09:15:00.000Z'
    })

    const client = new QueryClient()
    client.setQueryData(['libraries'], [])
    client.setQueryData(['library-tree', 'lib-react', []], [])
    client.setQueryData(['library-multi-files', 'lib-react', ['doc-1']], [])
    client.setQueryData(['library-file', 'lib-react', 'doc-1'], null)
    client.setQueryData(['document-detail', 'doc-1'], null)

    invalidateLibraryDocumentQueries(client, 'lib-react', 'doc-1')

    expect(client.getQueryState(['libraries'])?.isInvalidated).toBe(true)
    expect(client.getQueryState(['library-tree', 'lib-react', []])?.isInvalidated).toBe(true)
    expect(
      client.getQueryState(['library-multi-files', 'lib-react', ['doc-1']])?.isInvalidated
    ).toBe(true)
    expect(client.getQueryState(['library-file', 'lib-react', 'doc-1'])?.isInvalidated).toBe(true)
    expect(client.getQueryState(['document-detail', 'doc-1'])?.isInvalidated).toBe(true)
  })
})
