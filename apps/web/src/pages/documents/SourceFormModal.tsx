import { useState } from 'react'
import { CompassOutlined, GithubOutlined, GlobalOutlined } from '@ant-design/icons'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Alert, App, AutoComplete, Button, Form, Input, Modal, Radio, Tag } from 'antd'
import {
  DOCUMENT_SOURCE_DEFAULTS,
  DOCUMENT_SOURCE_LIMITS,
  parseGithubRepositoryUrl,
  type CategorySummary,
  type DocumentSource,
  type LibrarySummary,
  type SourceInspection
} from '@loci/shared'
import {
  createLibrary,
  fetchLibraryPages,
  inspectSource,
  syncLibrary,
  updateLibrary
} from '@/api/libraries'
import { getLocalLibraryRemovalWarning } from '@/components/library/library-form'
import {
  buildScopePathOptions,
  inferDefaultName,
  inferGithubDefaultScopePath,
  toSourceInput,
  validateScopePathField,
  type SourceFormValue
} from './source-form'

interface SourceFormModalProps {
  editing: LibrarySummary | DocumentSource | 'new' | null
  categories: CategorySummary[]
  onClose: () => void
  onSaved: () => void
}

type FetchTargetMode = 'source' | 'explicit'

/** 新增与编辑文档库弹窗：聚焦来源地址、规模探测、分类版本与收录路径，移除底层抓取旋钮。 */
export function SourceFormModal(props: SourceFormModalProps): React.JSX.Element {
  const { message, modal } = App.useApp()
  const client = useQueryClient()
  const [form] = Form.useForm<SourceFormValue & { explicitUrlsText?: string }>()
  const [inspection, setInspection] = useState<SourceInspection | null>(null)
  const [fetchTargetMode, setFetchTargetMode] = useState<FetchTargetMode>('source')
  const [nameManuallyEdited, setNameManuallyEdited] = useState(false)
  const [scopeManuallyEdited, setScopeManuallyEdited] = useState(false)

  const url = Form.useWatch('url', form) ?? ''
  const current = typeof props.editing === 'object' ? props.editing : null
  const isEditing = current !== null
  const isGithub = Boolean(parseGithubRepositoryUrl(url))
  const effectiveTargetMode: FetchTargetMode = isGithub ? 'source' : fetchTargetMode
  const scopeOptions = buildScopePathOptions(url, inspection)

  const invalidateLibraryCaches = (): void => {
    void client.invalidateQueries({ queryKey: ['categories'] })
    void client.invalidateQueries({ queryKey: ['libraries'] })
    void client.invalidateQueries({ queryKey: ['library-crawl-statuses'] })
  }

  // 探测来源规模
  const inspect = useMutation({
    mutationFn: inspectSource,
    onSuccess: (data: SourceInspection) => {
      setInspection(data)
      const pageText =
        data.estimatedPages !== null ? `约 ${data.estimatedPages} 页` : `${data.discoveredPages} 页`
      void message.success(`探测完成：预估 ${pageText}（发现策略: ${data.discovery}）`)
    },
    onError: (error: Error) => void message.error(`探测失败: ${error.message}`)
  })

  // 保存与抓取操作
  const save = useMutation({
    mutationFn: async (values: SourceFormValue & { explicitUrlsText?: string }) => {
      const input = toSourceInput(values, current)
      if (current) return updateLibrary(current.id, input)

      const created = await createLibrary(input)
      try {
        if (effectiveTargetMode === 'explicit' && values.explicitUrlsText?.trim()) {
          const urls = values.explicitUrlsText
            .split('\n')
            .map((item) => item.trim())
            .filter(Boolean)
          if (urls.length > 0) {
            await fetchLibraryPages(created.id, urls)
            return created
          }
        }
        await syncLibrary(created.id)
        return created
      } catch (error) {
        // 创建文档库已落库成功，启动抓取异常时仍需刷新库与分类缓存
        invalidateLibraryCaches()
        throw error
      }
    },
    onSuccess: () => {
      props.onClose()
      invalidateLibraryCaches()
      props.onSaved()
      void message.success(isEditing ? '文档库配置已更新' : '已创建文档库并开始抓取')
    },
    onError: (error: Error) => void message.error(error.message)
  })

  const handleInspect = async (): Promise<void> => {
    try {
      const valid = await form.validateFields(['url', 'scopePath'])
      inspect.mutate({
        url: valid.url.trim(),
        scopePath: valid.scopePath?.trim() || undefined,
        excludePathPattern: current?.excludePathPattern ?? null
      })
    } catch {
      void message.warning('请先输入有效的起始 URL 与收录路径')
    }
  }

  const handleSubmit = async (): Promise<void> => {
    let values: SourceFormValue & { explicitUrlsText?: string }
    try {
      values = await form.validateFields()
    } catch {
      return
    }

    if (current) {
      const input = toSourceInput(values, current)
      const warning = getLocalLibraryRemovalWarning(current, {
        kind: input.kind ?? current.kind,
        url: input.url,
        scopePath: input.scopePath ?? current.scopePath,
        excludePathPattern: input.excludePathPattern
      })
      if (warning) {
        modal.confirm({
          title: '保存并立即清理范围外的旧文档？',
          content: warning,
          okText: '确认更新',
          okButtonProps: { danger: true },
          cancelText: '取消',
          onOk: () => save.mutateAsync(values)
        })
        return
      }
    }

    save.mutate(values)
  }

  const initialValues: Partial<SourceFormValue> = current
    ? {
        url: current.url,
        name: current.name,
        category: current.category,
        version: current.version,
        scopePath: current.scopePath
      }
    : {
        scopePath: DOCUMENT_SOURCE_DEFAULTS.scopePath
      }

  return (
    <Modal
      open={props.editing !== null}
      title={current ? `编辑文档库：${current.name}` : '添加并抓取文档库'}
      width={560}
      okText={isEditing ? '保存修改' : '立即抓取'}
      cancelText="取消"
      confirmLoading={save.isPending}
      onCancel={props.onClose}
      onOk={() => void handleSubmit()}
      destroyOnHidden
    >
      <Form
        form={form}
        layout="vertical"
        initialValues={initialValues}
        onValuesChange={(changed) => {
          if ('url' in changed || 'scopePath' in changed) {
            setInspection(null)
          }
          if ('name' in changed) {
            setNameManuallyEdited(Boolean(changed.name?.trim()))
          }
          if ('scopePath' in changed) {
            setScopeManuallyEdited(Boolean(changed.scopePath?.trim()))
          }
          if ('url' in changed) {
            const nextUrl = changed.url ?? ''
            if (parseGithubRepositoryUrl(nextUrl)) {
              setFetchTargetMode('source')
            }
            if (!isEditing && !nameManuallyEdited) {
              form.setFieldValue('name', inferDefaultName(nextUrl))
            }
            if (!isEditing && !scopeManuallyEdited) {
              form.setFieldValue(
                'scopePath',
                inferGithubDefaultScopePath(nextUrl) ?? DOCUMENT_SOURCE_DEFAULTS.scopePath
              )
            }
          }
        }}
        className="pt-3"
      >
        <Form.Item
          name="url"
          label={
            <div className="flex w-full items-center justify-between">
              <span>{isGithub ? 'GitHub 仓库地址' : '文档站点 URL'}</span>
              {!isEditing && (
                <Button
                  type="link"
                  size="small"
                  icon={<CompassOutlined />}
                  loading={inspect.isPending}
                  onClick={() => void handleInspect()}
                  className="h-auto p-0! text-xs"
                >
                  探测规模
                </Button>
              )}
            </div>
          }
          rules={[
            { required: true, message: '请输入目标 URL' },
            { type: 'url', message: '请输入合法的 HTTP 或 HTTPS 地址' }
          ]}
          extra={
            isGithub
              ? '支持任意公开 GitHub 仓库或子目录链接，自动同步 Markdown 文档。'
              : '输入文档站点首页或子目录，自动识别 llms.txt、OpenAPI 或 HTML。'
          }
        >
          <Input
            prefix={isGithub ? <GithubOutlined /> : <GlobalOutlined />}
            placeholder={isGithub ? 'https://github.com/vuejs/core' : 'https://react.dev'}
            disabled={isEditing}
          />
        </Form.Item>

        {inspection && (
          <Alert
            type="info"
            showIcon
            className="mb-4 text-xs"
            title={`探测策略: ${inspection.discovery} · 预估页面数: ${inspection.estimatedPages !== null ? `~${inspection.estimatedPages}` : inspection.discoveredPages}`}
            description={
              inspection.pathGroups?.length ? (
                <div className="mt-1 flex flex-wrap gap-1">
                  {inspection.pathGroups.slice(0, 6).map((group) => (
                    <Tag
                      key={group.path}
                      className="cursor-pointer text-[10px]"
                      onClick={() => {
                        setScopeManuallyEdited(true)
                        form.setFieldValue('scopePath', group.path)
                      }}
                    >
                      {group.path} ({group.pages}页)
                    </Tag>
                  ))}
                </div>
              ) : undefined
            }
          />
        )}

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
          <Input maxLength={DOCUMENT_SOURCE_LIMITS.nameLength.max} placeholder="例如：react" />
        </Form.Item>

        <div className="grid grid-cols-2 gap-3">
          <Form.Item name="category" label="分类">
            <AutoComplete
              allowClear
              placeholder="默认未分类，可输入新分类"
              options={props.categories.map(({ name }) => ({ value: name }))}
            />
          </Form.Item>
          <Form.Item name="version" label="版本">
            <Input allowClear placeholder="默认 latest，例如 v18" />
          </Form.Item>
        </div>

        {!isEditing && !isGithub && (
          <div className="mb-4">
            <Radio.Group
              value={effectiveTargetMode}
              onChange={(e) => setFetchTargetMode(e.target.value as FetchTargetMode)}
              size="small"
              className="mb-2"
            >
              <Radio.Button value="source">整站/子树抓取</Radio.Button>
              <Radio.Button value="explicit">精确指定页面</Radio.Button>
            </Radio.Group>

            {effectiveTargetMode === 'explicit' && (
              <Form.Item
                name="explicitUrlsText"
                label="指定页面 URL 列表（每行一个）"
                rules={[{ required: true, whitespace: true, message: '请输入至少一个页面 URL' }]}
                className="mb-0"
              >
                <Input.TextArea
                  rows={3}
                  placeholder="https://example.com/docs/intro&#10;https://example.com/docs/api"
                />
              </Form.Item>
            )}
          </div>
        )}

        {effectiveTargetMode === 'source' && (
          <Form.Item
            name="scopePath"
            label="收录路径（可选）"
            rules={[
              {
                validator: async (_, value: unknown) => {
                  const err = validateScopePathField(value)
                  if (err) throw new Error(err)
                }
              }
            ]}
            extra={
              isGithub
                ? '默认 / 收录整个仓库，也可限定如 /docs 子目录。'
                : '默认 / 收录整站，也可从候选项或探测结果选择子路径。'
            }
            className="mb-0"
          >
            <AutoComplete
              allowClear
              placeholder="/（默认全部内容）"
              options={scopeOptions}
              filterOption={(inputValue, option) =>
                String(option?.value ?? '')
                  .toLowerCase()
                  .includes(inputValue.trim().toLowerCase()) ||
                String(option?.label ?? '')
                  .toLowerCase()
                  .includes(inputValue.trim().toLowerCase())
              }
            />
          </Form.Item>
        )}
      </Form>
    </Modal>
  )
}
