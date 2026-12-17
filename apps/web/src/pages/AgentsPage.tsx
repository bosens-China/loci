import {
  CheckCircleFilled,
  DeleteOutlined,
  ExclamationCircleOutlined,
  FolderOpenOutlined,
  ReloadOutlined,
  RobotOutlined
} from '@ant-design/icons'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Alert, App, Avatar, Button, Card, Popconfirm, Space, Tag, Typography } from 'antd'
import type { AgentClient, AgentIntegrationStatus } from '@loci/shared'
import { getAgentIntegrations, removeAgentIntegration, setupAgentIntegration } from '@/api/agents'
import { AsyncState } from '@/components/AsyncState'
import { PageHeader } from '@/components/PageHeader'
import {
  AGENT_INTEGRATION_FEEDBACK_META,
  AGENT_STATE_META,
  canRemoveAgentIntegration,
  resolveAgentIntegrationFeedback,
  summarizeAgentStatuses,
  type AgentIntegrationActionIntent
} from '@/pages/agent-integration-state'

const QUERY_KEY = ['agent-integrations'] as const

interface MutationInput {
  action: AgentIntegrationActionIntent
  client: AgentClient
}

/** 展示 5 款主流 AI 编程助手的 AgentWeave 插件接入状态与旧版清理入口。 */
export function AgentsPage(): React.JSX.Element {
  const { message } = App.useApp()
  const queryClient = useQueryClient()
  const query = useQuery({ queryKey: QUERY_KEY, queryFn: getAgentIntegrations })
  const mutation = useMutation({
    mutationFn: ({ action, client }: MutationInput) =>
      action === 'remove' ? removeAgentIntegration(client) : setupAgentIntegration(client),
    onSuccess: (result, variables) => {
      queryClient.setQueryData<AgentIntegrationStatus[]>(QUERY_KEY, (current) =>
        current?.map((item) => (item.client === result.status.client ? result.status : item))
      )
      const fb =
        AGENT_INTEGRATION_FEEDBACK_META[resolveAgentIntegrationFeedback(result, variables.action)]
      void message[fb.level](fb.text)
    },
    onError: (error: Error) => void message.error(error.message)
  })

  const list = query.data ?? []
  const { installedCount, attentionCount } = summarizeAgentStatuses(list)
  const pendingAction = (client: AgentClient): 'setup' | 'remove' | null => {
    if (!mutation.isPending || mutation.variables?.client !== client) return null
    return mutation.variables.action === 'remove' ? 'remove' : 'setup'
  }

  return (
    <div className="px-6 py-6 sm:px-8 sm:py-8">
      <PageHeader
        title="Agent 接入"
        description="将 Loci 文档检索能力一键接入主流 AI 编程助手，所有配置仅保存在本机。"
        action={
          <Button
            icon={<ReloadOutlined />}
            loading={query.isFetching}
            onClick={() => void query.refetch()}
          >
            重新检查
          </Button>
        }
      />

      <Card size="small" className="mb-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[var(--ant-color-primary)] text-lg text-[var(--ant-color-text-light-solid)]">
              <RobotOutlined />
            </div>
            <div>
              <div className="text-sm font-semibold">
                支持 {list.length || 5} 款主流 AI 编程助手（Codex、Claude Code、Cursor、Google
                Antigravity、Pi）
              </div>
              <div className="mt-0.5 text-xs text-[var(--ant-color-text-secondary)]">
                已接入{' '}
                <span className="font-semibold text-[var(--ant-color-success)]">
                  {installedCount}
                </span>{' '}
                款 · 需处理{' '}
                <span className="font-semibold text-[var(--ant-color-warning)]">
                  {attentionCount}
                </span>{' '}
                款
              </div>
            </div>
          </div>
          <Typography.Text type="secondary" className="text-xs">
            底层采用标准 AgentWeave 插件格式，也可直接在 AgentWeave 中统一管理
          </Typography.Text>
        </div>
      </Card>

      <AsyncState
        loading={query.isLoading}
        error={query.error}
        empty={!query.isLoading && !query.error && list.length === 0}
        emptyText="暂无可接入的 Agent 客户端"
        onRetry={() => void query.refetch()}
      >
        <div className="space-y-4">
          {list.map((status) => (
            <AgentCard
              key={status.client}
              status={status}
              pending={pendingAction(status.client)}
              onSetup={() =>
                mutation.mutate({
                  action:
                    status.status === 'installed' || status.status === 'outdated'
                      ? 'update'
                      : 'setup',
                  client: status.client
                })
              }
              onRemove={() => mutation.mutateAsync({ action: 'remove', client: status.client })}
            />
          ))}
        </div>
      </AsyncState>
    </div>
  )
}

interface AgentCardProps {
  status: AgentIntegrationStatus
  pending: 'setup' | 'remove' | null
  onSetup: () => void
  onRemove: () => Promise<unknown>
}

function AgentCard({ status, pending, onSetup, onRemove }: AgentCardProps): React.JSX.Element {
  const stateMeta = AGENT_STATE_META[status.status]
  const isInstalled = status.status === 'installed'
  const isUpdate = isInstalled || status.status === 'outdated'
  const removable = canRemoveAgentIntegration(status)
  const hasDetails = status.legacyPending || status.warnings.length > 0 || status.paths.length > 0

  return (
    <Card
      hoverable
      className="shadow-xs transition-all hover:border-[var(--ant-color-primary)]"
      classNames={{ body: 'px-5! py-4!' }}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <Avatar
            shape="square"
            icon={<RobotOutlined />}
            className="shrink-0 bg-[var(--ant-color-fill-quaternary)]! text-[var(--ant-color-primary)]!"
          />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Typography.Text strong className="text-base">
                {status.label}
              </Typography.Text>
              <Tag color={status.detected ? 'blue' : 'default'}>
                {status.detected ? '已检测到' : '未检测到'}
              </Tag>
              <Tag color={stateMeta.color} icon={isInstalled ? <CheckCircleFilled /> : undefined}>
                {stateMeta.label}
              </Tag>
            </div>
            <Typography.Text type="secondary" className="mt-0.5 block text-xs">
              {status.message ?? stateMeta.description}
            </Typography.Text>
          </div>
        </div>

        <Space size={8}>
          <Button
            type={isInstalled ? 'default' : 'primary'}
            loading={pending === 'setup'}
            disabled={status.status === 'unavailable' || pending === 'remove'}
            onClick={onSetup}
          >
            {isUpdate ? '更新配置' : '一键接入'}
          </Button>
          <Popconfirm
            title={`移除 ${status.label} 的 Loci 接入？`}
            description="将卸载 Loci 插件并清理遗留的旧版规则和 Skill。"
            okText="确认移除"
            cancelText="取消"
            okButtonProps={{ danger: true }}
            disabled={!removable || pending === 'setup'}
            onConfirm={onRemove}
          >
            <Button
              danger
              icon={<DeleteOutlined />}
              loading={pending === 'remove'}
              disabled={!removable || pending === 'setup'}
              aria-label={`移除 ${status.label} 接入`}
            >
              移除接入
            </Button>
          </Popconfirm>
        </Space>
      </div>

      {hasDetails && (
        <div className="mt-3 space-y-2.5 border-t border-[var(--ant-color-border-secondary)] pt-3">
          {status.legacyPending && (
            <Alert
              type="info"
              showIcon
              title="检测到旧版 Loci 规则或 Skill，一键接入时会自动清理旧版规则和 Skill"
              description={
                status.legacyPaths.length > 0 ? (
                  <div className="font-mono text-xs break-all">
                    {status.legacyPaths.join(' · ')}
                  </div>
                ) : undefined
              }
            />
          )}
          {status.warnings.length > 0 && (
            <Alert
              type="warning"
              showIcon
              icon={<ExclamationCircleOutlined />}
              title={status.warnings[0]}
              description={
                status.warnings.length > 1 ? status.warnings.slice(1).join('；') : undefined
              }
            />
          )}
          {status.paths.length > 0 && (
            <div className="rounded-md bg-[var(--ant-color-fill-quaternary)] px-3 py-2 text-xs">
              <div className="mb-1 flex items-center gap-1.5 text-[var(--ant-color-text-secondary)]">
                <FolderOpenOutlined />
                <span>已安装路径</span>
              </div>
              <div className="space-y-0.5 font-mono text-[11px] text-[var(--ant-color-text-tertiary)]">
                {status.paths.map((itemPath) => (
                  <Typography.Text
                    key={itemPath}
                    className="block text-[11px]!"
                    ellipsis={{ tooltip: itemPath }}
                  >
                    {itemPath}
                  </Typography.Text>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </Card>
  )
}
