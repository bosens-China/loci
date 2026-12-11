import { useState } from 'react'
import {
  DeleteOutlined,
  EditOutlined,
  MenuOutlined,
  PlusOutlined,
  ReloadOutlined
} from '@ant-design/icons'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert,
  App,
  Button,
  Card,
  Empty,
  Form,
  Input,
  InputNumber,
  List,
  Modal,
  Popconfirm,
  Space,
  Tag,
  Typography
} from 'antd'
import type { DocumentSectionDetail, EditDocumentSectionInput } from '@loci/shared'
import { ApiError } from '@/api/client'
import { editDocumentSection, listDocumentSections } from '@/api/documents'
import { invalidateLibraryDocumentQueries } from './document-edit-form'
import {
  createSectionAddInput,
  createSectionDeleteInput,
  createSectionUpdateInput,
  formatSectionLevelLabel,
  resolveNextSectionPreview,
  type SectionPreviewState
} from './document-sections-form'

export interface DocumentSectionsModalProps {
  docId: string | null
  libraryId: string
  title: string
  open: boolean
  onClose: () => void
  onDocumentUpdated?: () => void
}

interface SectionFormValues {
  heading?: string
  level?: number | null
  content?: string
}

/** 文档小节 CRUD 管理弹窗：查看、新增、编辑与删除 Markdown 小节。 */
export function DocumentSectionsModal(props: DocumentSectionsModalProps): React.JSX.Element {
  const { docId, libraryId, title, open, onClose, onDocumentUpdated } = props
  const { message, modal } = App.useApp()
  const client = useQueryClient()

  const [editingSection, setEditingSection] = useState<DocumentSectionDetail | 'new' | null>(null)
  const [previewSection, setPreviewSection] = useState<SectionPreviewState | null>(null)
  const [form] = Form.useForm<SectionFormValues>()

  // 直接获取全量小节列表，每个小节包含纯正文 body 及 updatedAt 版本号
  const sectionsQuery = useQuery({
    queryKey: ['document-sections', docId],
    queryFn: () => (docId ? listDocumentSections(docId) : []),
    enabled: Boolean(docId && open)
  })

  const refreshSections = async (): Promise<DocumentSectionDetail[]> => {
    const result = await sectionsQuery.refetch()
    const next = result.data ?? []
    setPreviewSection((prev) => {
      if (!prev) return null
      const matched = next.find((item) => item.id === prev.id)
      return matched ? { id: matched.id, body: matched.body } : null
    })
    return next
  }

  const editMutation = useMutation({
    mutationFn: async (input: EditDocumentSectionInput) => {
      if (!docId) throw new Error('缺少文档 ID')
      return editDocumentSection(docId, input)
    },
    onSuccess: async (_saved, variables) => {
      const previousSections = sectionsQuery.data ?? []
      const result = await sectionsQuery.refetch()
      setPreviewSection((prev) =>
        resolveNextSectionPreview(
          prev,
          variables.action,
          variables.sectionId,
          previousSections,
          result.data ?? []
        )
      )
      invalidateLibraryDocumentQueries(client, libraryId, docId)
      onDocumentUpdated?.()
      setEditingSection(null)
      void message.success('小节变更已保存')
    },
    onError: (error: Error) => {
      if (
        (error instanceof ApiError && error.status === 409) ||
        (error as { status?: number }).status === 409
      ) {
        void message.error('小节或文档已被其他进程修改，产生版本冲突。请刷新后重新编辑。')
        void refreshSections()
      } else {
        void message.error(error.message)
      }
    }
  })

  const handleOpenAdd = (): void => {
    setEditingSection('new')
    form.resetFields()
    form.setFieldsValue({ heading: '', level: 2, content: '' })
  }

  // 直接使用小节自身提供的纯正文 body，不经过 /api/read，防止截断且避免重复标题
  const handleOpenEdit = (section: DocumentSectionDetail): void => {
    setEditingSection(section)
    form.resetFields()
    if (section.level === 0) {
      form.setFieldsValue({ content: section.body })
    } else {
      form.setFieldsValue({
        heading: section.title,
        level: section.level,
        content: section.body
      })
    }
  }

  const handlePreview = (section: DocumentSectionDetail): void => {
    setPreviewSection({ id: section.id, body: section.body })
  }

  const sections = sectionsQuery.data ?? []
  const isSaveDisabled = sectionsQuery.isLoading || sectionsQuery.isError
  const isPreambleEditing =
    editingSection !== null && editingSection !== 'new' && editingSection.level === 0

  const handleSave = async (): Promise<void> => {
    try {
      const values = await form.validateFields()
      if (editingSection === 'new') {
        const latestUpdatedAt = sections[0]?.updatedAt
        editMutation.mutate(
          createSectionAddInput(
            {
              heading: values.heading ?? '',
              level: values.level,
              content: values.content ?? ''
            },
            latestUpdatedAt
          )
        )
      } else if (editingSection) {
        const nextContent = values.content ?? ''
        const input = createSectionUpdateInput(editingSection, {
          ...values,
          content: nextContent
        })
        if (nextContent !== editingSection.body) {
          modal.confirm({
            title: '替换小节正文？',
            content: editingSection.level === 0 ? '引言' : editingSection.title,
            okText: '替换正文',
            cancelText: '取消',
            focusable: { autoFocusButton: 'cancel' },
            okButtonProps: { danger: true },
            onOk: () => editMutation.mutateAsync(input)
          })
        } else {
          editMutation.mutate(input)
        }
      }
    } catch {
      // 校验失败
    }
  }

  return (
    <Modal
      open={open}
      title={
        <div className="flex items-center gap-2">
          <MenuOutlined />
          <span>小节管理：{title}</span>
        </div>
      }
      width={720}
      footer={null}
      onCancel={() => {
        setEditingSection(null)
        setPreviewSection(null)
        onClose()
      }}
      destroyOnHidden
    >
      <div className="space-y-4 pt-2">
        <div className="flex items-center justify-between">
          <Typography.Text type="secondary" className="text-xs">
            当前文档共 {sections.length} 个小节，支持独立读取、新增、修改与删除
          </Typography.Text>
          <Space>
            <Button size="small" icon={<ReloadOutlined />} onClick={() => void refreshSections()}>
              刷新
            </Button>
            <Button type="primary" size="small" icon={<PlusOutlined />} onClick={handleOpenAdd}>
              新增小节
            </Button>
          </Space>
        </div>

        {sectionsQuery.isError && (
          <Alert
            type="error"
            showIcon
            title="加载小节列表失败"
            description={sectionsQuery.error?.message}
            action={
              <Button size="small" icon={<ReloadOutlined />} onClick={() => void refreshSections()}>
                重试
              </Button>
            }
          />
        )}

        {/* 编辑/新增小节表单 */}
        {editingSection && (
          <Card
            size="small"
            title={
              editingSection === 'new'
                ? '新增小节'
                : isPreambleEditing
                  ? '编辑引言（首个标题前正文）'
                  : `编辑小节: ${editingSection.title}`
            }
            extra={
              <Button type="text" size="small" onClick={() => setEditingSection(null)}>
                取消
              </Button>
            }
            className="border-[var(--ant-color-primary)] shadow-xs bg-[var(--ant-color-fill-quaternary)]"
          >
            <Form form={form} layout="vertical">
              {!isPreambleEditing && (
                <div className="grid grid-cols-[1fr_100px] gap-3">
                  <Form.Item
                    name="heading"
                    label="小节标题"
                    rules={[{ required: true, whitespace: true, message: '请输入标题' }]}
                  >
                    <Input placeholder="输入标题名称" />
                  </Form.Item>
                  <Form.Item
                    name="level"
                    label="层级"
                    rules={[
                      {
                        required: true,
                        type: 'number',
                        min: 1,
                        max: 6,
                        message: '层级为 1~6'
                      }
                    ]}
                  >
                    <InputNumber min={1} max={6} precision={0} className="w-full" />
                  </Form.Item>
                </div>
              )}
              <Form.Item name="content" label="小节正文 (Markdown)">
                <Input.TextArea
                  rows={6}
                  placeholder={
                    isPreambleEditing
                      ? '输入文档首个标题前的引言 Markdown 正文...'
                      : '输入小节 Markdown 正文（无需重复包含标题行，父级标题小节可留空）...'
                  }
                />
              </Form.Item>
              <div className="flex justify-end">
                <Button
                  type="primary"
                  loading={editMutation.isPending}
                  disabled={isSaveDisabled}
                  onClick={handleSave}
                >
                  保存小节
                </Button>
              </div>
            </Form>
          </Card>
        )}

        {/* 预览小节浮层 */}
        {previewSection !== null && (
          <Card
            size="small"
            title="小节纯正文预览"
            extra={
              <Button type="text" size="small" onClick={() => setPreviewSection(null)}>
                关闭预览
              </Button>
            }
            className="border-[var(--ant-color-border-secondary)] shadow-xs"
          >
            <pre className="max-h-48 overflow-y-auto font-mono text-xs whitespace-pre-wrap m-0">
              {previewSection.body || '*(正文为空)*'}
            </pre>
          </Card>
        )}

        {/* 小节列表 */}
        <List
          size="small"
          bordered
          loading={sectionsQuery.isLoading}
          dataSource={sections}
          locale={{ emptyText: <Empty description="当前文档未提取到子小节" /> }}
          renderItem={(section) => (
            <List.Item
              actions={[
                <Button key="view" type="link" size="small" onClick={() => handlePreview(section)}>
                  预览
                </Button>,
                <Button
                  key="edit"
                  type="link"
                  size="small"
                  icon={<EditOutlined />}
                  onClick={() => handleOpenEdit(section)}
                >
                  编辑
                </Button>,
                <Popconfirm
                  key="delete"
                  title="确认删除此小节？"
                  okText="删除"
                  cancelText="取消"
                  okButtonProps={{ danger: true }}
                  onConfirm={() => editMutation.mutateAsync(createSectionDeleteInput(section))}
                >
                  <Button type="link" size="small" danger icon={<DeleteOutlined />}>
                    删除
                  </Button>
                </Popconfirm>
              ]}
            >
              <div className="flex items-center gap-2">
                <Tag
                  variant="filled"
                  color={section.level === 0 ? 'default' : 'blue'}
                  className="m-0! font-mono"
                >
                  {formatSectionLevelLabel(section.level)}
                </Tag>
                <Typography.Text strong className="text-sm">
                  {section.title}
                </Typography.Text>
                <Typography.Text type="secondary" className="text-xs">
                  ({section.charCount} 字符)
                </Typography.Text>
              </div>
            </List.Item>
          )}
        />
      </div>
    </Modal>
  )
}
