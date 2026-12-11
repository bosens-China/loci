import { DownOutlined, RightOutlined } from '@ant-design/icons'
import { Button, Form, Input, InputNumber, Select } from 'antd'
import { DOCUMENT_SOURCE_DEFAULTS, DOCUMENT_SOURCE_LIMITS } from '@loci/shared'

export interface SourceAdvancedFieldsProps {
  isGithub: boolean
  expanded: boolean
  onToggle: () => void
}

/** 文档库弹窗的折叠高级抓取配置：按 Web 站点与 GitHub 仓库分别展示对应边界参数。 */
export function SourceAdvancedFields(props: SourceAdvancedFieldsProps): React.JSX.Element {
  const { isGithub, expanded, onToggle } = props

  return (
    <div className="border-t border-[var(--ant-color-split)] pt-3">
      <Button
        type="text"
        size="small"
        icon={expanded ? <DownOutlined /> : <RightOutlined />}
        onClick={onToggle}
        className="mb-3 p-0! text-xs text-[var(--ant-color-text-secondary)]"
      >
        {expanded
          ? '收起抓取高级配置'
          : isGithub
            ? '展开抓取高级配置（页数上限、仓库体积上限等）'
            : '展开抓取高级配置（收录范围、排除正则、模式等）'}
      </Button>

      {expanded && (
        <div className="space-y-3 rounded-lg bg-[var(--ant-color-fill-quaternary)] p-3">
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="scopePath" label="限定路径前缀" className="mb-0">
              <Input placeholder="/" disabled={isGithub} />
            </Form.Item>
            <Form.Item name="pageLimit" label="最大收录页数" className="mb-0">
              <InputNumber
                min={DOCUMENT_SOURCE_LIMITS.pageLimit.min}
                max={DOCUMENT_SOURCE_LIMITS.pageLimit.max}
                precision={0}
                className="w-full"
                placeholder={String(DOCUMENT_SOURCE_DEFAULTS.pageLimit)}
              />
            </Form.Item>
          </div>

          {isGithub ? (
            <div className="grid grid-cols-2 gap-3">
              <Form.Item name="githubArchiveLimitMb" label="仓库压缩包上限 (MB)" className="mb-0">
                <InputNumber
                  min={DOCUMENT_SOURCE_LIMITS.githubSizeMb.min}
                  max={DOCUMENT_SOURCE_LIMITS.githubSizeMb.max}
                  precision={0}
                  className="w-full"
                  placeholder="全局默认"
                />
              </Form.Item>
              <Form.Item
                name="githubMarkdownLimitMb"
                label="Markdown 总量上限 (MB)"
                className="mb-0"
              >
                <InputNumber
                  min={DOCUMENT_SOURCE_LIMITS.githubSizeMb.min}
                  max={DOCUMENT_SOURCE_LIMITS.githubSizeMb.max}
                  precision={0}
                  className="w-full"
                  placeholder="全局默认"
                />
              </Form.Item>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3">
                <Form.Item name="mode" label="抓取模式" className="mb-0">
                  <Select
                    options={[
                      { label: '自动推断 (推荐)', value: 'auto' },
                      { label: '纯 HTTP 快速抓取', value: 'http' },
                      { label: '无头浏览器渲染 (SPA/JS)', value: 'browser' }
                    ]}
                  />
                </Form.Item>
                <Form.Item name="excludePathPattern" label="排除路径正则" className="mb-0">
                  <Input
                    maxLength={DOCUMENT_SOURCE_LIMITS.excludePathPatternLength.max}
                    placeholder="^/(blog|v1)/"
                  />
                </Form.Item>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <Form.Item name="httpConcurrency" label="HTTP 并发数" className="mb-0">
                  <InputNumber
                    min={DOCUMENT_SOURCE_LIMITS.concurrency.min}
                    max={DOCUMENT_SOURCE_LIMITS.concurrency.max}
                    precision={0}
                    className="w-full"
                    placeholder="全局默认"
                  />
                </Form.Item>
                <Form.Item name="browserConcurrency" label="浏览器并发数" className="mb-0">
                  <InputNumber
                    min={DOCUMENT_SOURCE_LIMITS.concurrency.min}
                    max={DOCUMENT_SOURCE_LIMITS.concurrency.max}
                    precision={0}
                    className="w-full"
                    placeholder="全局默认"
                  />
                </Form.Item>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}
