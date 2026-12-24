import { CodeOutlined, RobotOutlined } from '@ant-design/icons'
import { Link } from '@tanstack/react-router'
import { Button, Space, Tag, Typography } from 'antd'

const SUPPORTED_AGENTS = ['Codex', 'Claude Code', 'Cursor', 'Antigravity', 'Pi'] as const

/** 无文档库时的友好引导卡片：明确 Web 定位为查看与修订工作台，引导通过 AI Agent 或 CLI 采集。 */
export function LibraryEmptyState(): React.JSX.Element {
  return (
    <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-[var(--ant-color-border)] bg-[var(--ant-color-fill-quaternary)] px-8 py-14 text-center">
      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-[var(--ant-color-primary-bg)] text-2xl text-[var(--ant-color-primary)]">
        <RobotOutlined />
      </div>

      <Typography.Title level={4} className="m-0! mb-2!">
        本机暂无文档库
      </Typography.Title>

      <Typography.Paragraph type="secondary" className="m-0! mb-6! max-w-lg text-sm">
        Loci Web 用于浏览、检索与修订本地文档。要收录新文档，请在你的 AI Agent 中直接让它抓取，
        或在终端运行 CLI 命令。
      </Typography.Paragraph>

      <div className="grid w-full max-w-2xl grid-cols-2 gap-4 text-left">
        <div className="rounded-lg border border-solid border-[var(--ant-color-border-secondary)] bg-[var(--ant-color-bg-container)] p-4">
          <div className="mb-2 flex items-center gap-2">
            <RobotOutlined className="text-[var(--ant-color-primary)]" />
            <Typography.Text strong className="text-sm">
              在 AI Agent 中直接抓取
            </Typography.Text>
          </div>
          <Typography.Paragraph type="secondary" className="mb-3! text-xs leading-relaxed">
            告诉你的助手要查阅的文档站点或 GitHub 仓库地址，它会自动探测并按需收录到本机。
          </Typography.Paragraph>
          <Space size={4} wrap>
            {SUPPORTED_AGENTS.map((name) => (
              <Tag key={name} variant="filled" className="m-0! text-xs">
                {name}
              </Tag>
            ))}
          </Space>
        </div>

        <div className="rounded-lg border border-solid border-[var(--ant-color-border-secondary)] bg-[var(--ant-color-bg-container)] p-4">
          <div className="mb-2 flex items-center gap-2">
            <CodeOutlined className="text-[var(--ant-color-success)]" />
            <Typography.Text strong className="text-sm">
              使用终端 CLI 命令
            </Typography.Text>
          </div>
          <Typography.Paragraph type="secondary" className="mb-3! text-xs leading-relaxed">
            在终端直接抓取文档站点、OpenAPI 接口文档或公开 GitHub 仓库：
          </Typography.Paragraph>
          <div className="space-y-1.5">
            <div className="rounded-md bg-[var(--ant-color-fill-tertiary)] px-3 py-1.5">
              <Typography.Text
                code
                copyable={{ text: 'loci inspect <url>' }}
                className="m-0! border-0! bg-transparent! p-0! font-mono text-xs"
              >
                loci inspect &lt;url&gt;
              </Typography.Text>
            </div>
            <div className="rounded-md bg-[var(--ant-color-fill-tertiary)] px-3 py-1.5">
              <Typography.Text
                code
                copyable={{ text: 'loci fetch <url>' }}
                className="m-0! border-0! bg-transparent! p-0! font-mono text-xs"
              >
                loci fetch &lt;url&gt;
              </Typography.Text>
            </div>
          </div>
        </div>
      </div>

      <div className="mt-6">
        <Link to="/agents">
          <Button type="link" icon={<RobotOutlined />}>
            前往配置 Agent 接入
          </Button>
        </Link>
      </div>
    </div>
  )
}
