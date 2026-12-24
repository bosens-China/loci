import { useMutation, useQueryClient } from '@tanstack/react-query'
import { App, AutoComplete, Form, Input, Modal } from 'antd'
import {
  DOCUMENT_SOURCE_LIMITS,
  type CategorySummary,
  type DocumentSource,
  type LibrarySummary
} from '@loci/shared'
import { updateLibrary } from '@/api/libraries'
import {
  toLibraryMetaUpdateInput,
  type LibraryMetaFormValue
} from '@/pages/documents/library-edit-form'

interface LibraryEditModalProps {
  library: LibrarySummary | DocumentSource | null
  categories: CategorySummary[]
  onClose: () => void
  onSaved: () => void
}

/** 极简文档库信息编辑弹窗：仅允许修改名称、分类与版本，不暴露来源地址或抓取规则配置。 */
export function LibraryEditModal(props: LibraryEditModalProps): React.JSX.Element {
  const { message } = App.useApp()
  const client = useQueryClient()
  const [form] = Form.useForm<LibraryMetaFormValue>()
  const current = props.library

  const save = useMutation({
    mutationFn: async (values: LibraryMetaFormValue) => {
      if (!current) throw new Error('未选择要编辑的文档库')
      return updateLibrary(current.id, toLibraryMetaUpdateInput(current, values))
    },
    onSuccess: () => {
      props.onClose()
      void client.invalidateQueries({ queryKey: ['categories'] })
      void client.invalidateQueries({ queryKey: ['libraries'] })
      props.onSaved()
      void message.success('文档库信息已更新')
    },
    onError: (error: Error) => void message.error(error.message)
  })

  const handleSubmit = async (): Promise<void> => {
    try {
      const values = await form.validateFields()
      save.mutate(values)
    } catch {
      // 表单校验失败时由 Form.Item 内联提示
    }
  }

  return (
    <Modal
      open={current !== null}
      title={current ? `编辑信息：${current.name}` : '编辑信息'}
      width={460}
      okText="保存"
      cancelText="取消"
      confirmLoading={save.isPending}
      onCancel={props.onClose}
      onOk={() => void handleSubmit()}
      destroyOnHidden
    >
      {current && (
        <Form
          form={form}
          layout="vertical"
          initialValues={{
            name: current.name,
            category: current.category,
            version: current.version
          }}
          className="pt-3"
        >
          <Form.Item
            name="name"
            label="文档库名称"
            rules={[
              { required: true, whitespace: true, message: '请输入文档库名称' },
              {
                max: DOCUMENT_SOURCE_LIMITS.nameLength.max,
                message: `名称不能超过 ${DOCUMENT_SOURCE_LIMITS.nameLength.max} 个字符`
              }
            ]}
          >
            <Input maxLength={DOCUMENT_SOURCE_LIMITS.nameLength.max} placeholder="请输入名称" />
          </Form.Item>

          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="category" label="分类" className="mb-0">
              <AutoComplete
                allowClear
                placeholder="默认未分类，可输入新分类"
                options={props.categories.map(({ name }) => ({ value: name }))}
              />
            </Form.Item>
            <Form.Item name="version" label="版本" className="mb-0">
              <Input allowClear placeholder="默认 latest，例如 v18" />
            </Form.Item>
          </div>
        </Form>
      )}
    </Modal>
  )
}
