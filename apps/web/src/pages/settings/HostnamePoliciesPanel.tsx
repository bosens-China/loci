import { useState } from 'react'
import { DeleteOutlined, EditOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { App, Button, Form, Input, InputNumber, Modal, Popconfirm, Space, Table, Tag } from 'antd'
import {
  APP_SETTINGS_LIMITS,
  normalizeHostnamePolicyInput,
  type HostnameCrawlPolicy,
  type SaveHostnameCrawlPolicyInput
} from '@loci/shared'
import { deleteHostnamePolicy, listHostnamePolicies, saveHostnamePolicy } from '@/api/settings'
import {
  validateBatchIntervalField,
  validateBatchIntervalMaxField,
  validateHostnameField
} from '@/pages/settings/settings-validation'
import { formatDateTime } from '@/utils/format'

const QUERY_KEY = ['hostname-policies'] as const

/** 域名抓取策略管理面板：为特定域名定制并发与批次延迟限制。 */
export function HostnamePoliciesPanel(): React.JSX.Element {
  const { message } = App.useApp()
  const queryClient = useQueryClient()
  const [modalOpen, setModalOpen] = useState(false)
  const [editingPolicy, setEditingPolicy] = useState<HostnameCrawlPolicy | null>(null)
  const [form] = Form.useForm<SaveHostnameCrawlPolicyInput>()

  const query = useQuery({ queryKey: QUERY_KEY, queryFn: listHostnamePolicies })

  const saveMutation = useMutation({
    mutationFn: saveHostnamePolicy,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY })
      void message.success('域名策略已保存')
      setModalOpen(false)
    },
    onError: (error: Error) => void message.error(error.message)
  })

  const deleteMutation = useMutation({
    mutationFn: deleteHostnamePolicy,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY })
      void message.success('域名策略已删除')
    },
    onError: (error: Error) => void message.error(error.message)
  })

  const openAdd = (): void => {
    setEditingPolicy(null)
    form.resetFields()
    form.setFieldsValue({
      hostname: '',
      httpConcurrency: null,
      browserConcurrency: null,
      batchIntervalMinSeconds: null,
      batchIntervalMaxSeconds: null
    })
    setModalOpen(true)
  }

  const openEdit = (record: HostnameCrawlPolicy): void => {
    setEditingPolicy(record)
    form.setFieldsValue(record)
    setModalOpen(true)
  }

  const handleSave = async (): Promise<void> => {
    const values = await form.validateFields().catch(() => undefined)
    if (!values) return
    try {
      saveMutation.mutate(
        normalizeHostnamePolicyInput({
          hostname: values.hostname,
          httpConcurrency: values.httpConcurrency ?? null,
          browserConcurrency: values.browserConcurrency ?? null,
          batchIntervalMinSeconds: values.batchIntervalMinSeconds ?? null,
          batchIntervalMaxSeconds: values.batchIntervalMaxSeconds ?? null
        })
      )
    } catch (error) {
      void message.error(error instanceof Error ? error.message : '域名策略参数无效')
    }
  }

  const columns = [
    {
      title: '域名',
      dataIndex: 'hostname',
      key: 'hostname',
      render: (val: string) => (
        <Tag color="blue" className="font-mono">
          {val}
        </Tag>
      )
    },
    {
      title: 'HTTP 并发',
      dataIndex: 'httpConcurrency',
      key: 'httpConcurrency',
      render: (val: number | null) =>
        val !== null ? (
          `${val} 并发`
        ) : (
          <span className="text-[var(--ant-color-text-tertiary)]">默认</span>
        )
    },
    {
      title: '浏览器并发',
      dataIndex: 'browserConcurrency',
      key: 'browserConcurrency',
      render: (val: number | null) =>
        val !== null ? (
          `${val} 并发`
        ) : (
          <span className="text-[var(--ant-color-text-tertiary)]">默认</span>
        )
    },
    {
      title: '批次间隔 (毫秒)',
      key: 'batchInterval',
      render: (_: unknown, record: HostnameCrawlPolicy) => {
        if (record.batchIntervalMinSeconds === null && record.batchIntervalMaxSeconds === null) {
          return <span className="text-[var(--ant-color-text-tertiary)]">无间隔</span>
        }
        return `${record.batchIntervalMinSeconds ?? 0}ms ~ ${record.batchIntervalMaxSeconds ?? 0}ms`
      }
    },
    {
      title: '更新时间',
      dataIndex: 'updatedAt',
      key: 'updatedAt',
      render: (val: string) => formatDateTime(val)
    },
    {
      title: '操作',
      key: 'action',
      width: 120,
      render: (_: unknown, record: HostnameCrawlPolicy) => (
        <Space size={8}>
          <Button
            type="text"
            size="small"
            icon={<EditOutlined />}
            onClick={() => openEdit(record)}
          />
          <Popconfirm
            title="删除域名策略？"
            description={`删除后 ${record.hostname} 将恢复为全局默认并发设置。`}
            onConfirm={() => deleteMutation.mutate(record.hostname)}
          >
            <Button type="text" size="small" danger icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      )
    }
  ]

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="text-sm text-[var(--ant-color-text-secondary)]">
          为反爬严格或负载敏感的特定目标域名单独设置抓取速率与批次间隔。
        </div>
        <Space>
          <Button icon={<ReloadOutlined />} onClick={() => void query.refetch()}>
            刷新
          </Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={openAdd}>
            添加域名策略
          </Button>
        </Space>
      </div>

      <Table
        rowKey="hostname"
        columns={columns}
        dataSource={query.data ?? []}
        loading={query.isLoading}
        pagination={{ pageSize: 10 }}
        size="small"
      />

      <Modal
        open={modalOpen}
        title={editingPolicy ? `编辑策略: ${editingPolicy.hostname}` : '新增域名策略'}
        okText="保存策略"
        cancelText="取消"
        confirmLoading={saveMutation.isPending}
        onCancel={() => setModalOpen(false)}
        onOk={() => void handleSave()}
      >
        <Form form={form} layout="vertical" className="pt-2">
          <Form.Item
            name="hostname"
            label="域名 (Hostname)"
            required
            rules={[
              {
                validator: async (_, value: unknown) => {
                  const err = validateHostnameField(value)
                  if (err) throw new Error(err)
                }
              }
            ]}
          >
            <Input placeholder="docs.example.com" disabled={Boolean(editingPolicy)} />
          </Form.Item>

          <div className="grid grid-cols-2 gap-4">
            <Form.Item name="httpConcurrency" label="HTTP 并发数（留空使用默认）">
              <InputNumber
                min={APP_SETTINGS_LIMITS.concurrency.min}
                max={APP_SETTINGS_LIMITS.concurrency.max}
                precision={0}
                className="w-full"
                placeholder="默认"
              />
            </Form.Item>
            <Form.Item name="browserConcurrency" label="浏览器并发数（留空使用默认）">
              <InputNumber
                min={APP_SETTINGS_LIMITS.concurrency.min}
                max={APP_SETTINGS_LIMITS.concurrency.max}
                precision={0}
                className="w-full"
                placeholder="默认"
              />
            </Form.Item>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <Form.Item
              name="batchIntervalMinSeconds"
              label="最小批次间隔 (毫秒)"
              rules={[
                {
                  validator: async (_, value: unknown) => {
                    const err = validateBatchIntervalField(value, true)
                    if (err) throw new Error(err)
                  }
                }
              ]}
            >
              <InputNumber
                min={APP_SETTINGS_LIMITS.batchIntervalSeconds.disabled}
                max={APP_SETTINGS_LIMITS.batchIntervalSeconds.max}
                precision={0}
                className="w-full"
                placeholder="默认（或 0 / 100~3000）"
              />
            </Form.Item>
            <Form.Item
              name="batchIntervalMaxSeconds"
              label="最大批次间隔 (毫秒)"
              dependencies={['batchIntervalMinSeconds']}
              rules={[
                ({ getFieldValue }) => ({
                  validator: async (_, value: unknown) => {
                    const err = validateBatchIntervalMaxField(
                      getFieldValue('batchIntervalMinSeconds'),
                      value,
                      true
                    )
                    if (err) throw new Error(err)
                  }
                })
              ]}
            >
              <InputNumber
                min={APP_SETTINGS_LIMITS.batchIntervalSeconds.disabled}
                max={APP_SETTINGS_LIMITS.batchIntervalSeconds.max}
                precision={0}
                className="w-full"
                placeholder="默认（或 0 / 100~3000）"
              />
            </Form.Item>
          </div>
        </Form>
      </Modal>
    </div>
  )
}
