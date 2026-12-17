import { useState } from 'react'
import { ArrowLeftOutlined, RobotOutlined, SettingOutlined } from '@ant-design/icons'
import { Button, Layout, Typography } from 'antd'
import { Link, useLocation } from '@tanstack/react-router'
import { ActiveTaskIndicator } from '@/components/shell/ActiveTaskIndicator'
import { LociLogo } from '@/components/shell/LociLogo'
import {
  getSecondaryViewLabel,
  resolveActiveMenuKey,
  type ActiveNavRoute
} from '@/components/shell/navigation-utils'
import { ShellLayoutContext } from '@/components/shell/ShellLayoutContext'
import { ThemeSwitcher } from '@/components/shell/ThemeSwitcher'
import { UpdateIndicator } from '@/components/shell/UpdateIndicator'

interface AppShellProps {
  children: React.ReactNode
}

interface SecondaryNavItem {
  key: Exclude<ActiveNavRoute, '/documents'>
  label: string
  icon: React.ReactNode
}

/** 顶栏右侧辅助功能导航项，保持文档库与阅读区独占全部视口宽度。 */
const secondaryNavItems: SecondaryNavItem[] = [
  {
    key: '/agents',
    label: 'Agent 接入',
    icon: <RobotOutlined />
  },
  {
    key: '/settings',
    label: '设置与数据',
    icon: <SettingOutlined />
  }
]

/** 阅读优先的全宽顶栏布局：无左侧管理栏，100% 视口宽度服务于文档库与 Markdown 阅读工作区。 */
export function AppShell({ children }: AppShellProps): React.JSX.Element {
  const location = useLocation()
  const [rawLayout, setRawLayout] = useState(false)
  const activeKey = resolveActiveMenuKey(location.pathname)
  const secondaryLabel = getSecondaryViewLabel(activeKey)

  return (
    <ShellLayoutContext.Provider value={{ rawLayout, setRawLayout }}>
      <Layout className="flex h-screen min-w-0 flex-col overflow-hidden">
        <Layout.Header className="z-10 flex h-14 shrink-0 items-center justify-between gap-4 border-b border-[var(--ant-color-border-secondary)] bg-[var(--ant-color-bg-container)] px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <Link
              to="/documents"
              className="flex shrink-0 items-center gap-2.5 text-inherit no-underline transition-opacity hover:opacity-85"
            >
              <LociLogo className="h-7 w-7 shrink-0 select-none" />
              <Typography.Title level={4} className="m-0! text-base font-bold tracking-tight">
                Loci
              </Typography.Title>
            </Link>

            {secondaryLabel && (
              <div className="flex min-w-0 items-center gap-2">
                <div className="h-4 w-px shrink-0 bg-[var(--ant-color-border-secondary)]" />
                <Link to="/documents">
                  <Button
                    type="text"
                    size="small"
                    icon={<ArrowLeftOutlined />}
                    className="text-xs text-[var(--ant-color-text-secondary)] hover:text-[var(--ant-color-text)]"
                  >
                    文档库
                  </Button>
                </Link>
                <span className="text-xs text-[var(--ant-color-text-quaternary)]">/</span>
                <Typography.Text className="truncate text-sm font-medium">
                  {secondaryLabel}
                </Typography.Text>
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <ActiveTaskIndicator />
            <UpdateIndicator />
            <div className="h-4 w-px bg-[var(--ant-color-border-secondary)]" />
            <nav aria-label="主导航" className="flex items-center gap-1">
              {secondaryNavItems.map((item) => {
                const isActive = activeKey === item.key
                return (
                  <Link key={item.key} to={item.key}>
                    <Button
                      size="small"
                      color={isActive ? 'primary' : 'default'}
                      variant={isActive ? 'filled' : 'text'}
                      icon={item.icon}
                      className={
                        isActive
                          ? 'font-medium'
                          : 'text-[var(--ant-color-text-secondary)] hover:text-[var(--ant-color-text)]'
                      }
                    >
                      {item.label}
                    </Button>
                  </Link>
                )
              })}
            </nav>
            <div className="h-4 w-px bg-[var(--ant-color-border-secondary)]" />
            <ThemeSwitcher />
          </div>
        </Layout.Header>

        {rawLayout ? (
          <Layout.Content className="min-h-0 flex-1 overflow-hidden bg-[var(--ant-color-bg-layout)]">
            {children}
          </Layout.Content>
        ) : (
          <Layout.Content className="min-h-0 flex-1 overflow-y-auto bg-[var(--ant-color-bg-layout)] p-4 sm:p-6">
            <div className="rounded-xl border border-[var(--ant-color-border-secondary)] bg-[var(--ant-color-bg-container)] shadow-sm">
              {children}
            </div>
          </Layout.Content>
        )}
      </Layout>
    </ShellLayoutContext.Provider>
  )
}
