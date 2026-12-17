import { useState } from 'react'
import { BgColorsOutlined, DatabaseOutlined, SearchOutlined } from '@ant-design/icons'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Alert, App, Card, Segmented, Tabs, Typography } from 'antd'
import type { AppSettings, ThemeMode } from '@loci/shared'
import { getSettings, saveSettings } from '@/api/settings'
import { AsyncState } from '@/components/AsyncState'
import { ClearDataPanel } from '@/components/ClearDataPanel'
import { DataTransferPanel } from '@/components/DataTransferPanel'
import { PageHeader } from '@/components/PageHeader'
import { EmbeddingModelsPanel } from '@/pages/settings/EmbeddingModelsPanel'
import { getStoredThemeMode, setStoredThemeMode } from '@/utils/theme'

const SETTINGS_QUERY_KEY = ['settings'] as const

const themeOptions: Array<{ label: string; value: ThemeMode }> = [
  { label: '跟随系统', value: 'auto' },
  { label: '浅色模式', value: 'light' },
  { label: '深色模式', value: 'dark' }
]

/** 设置与数据页面：聚焦界面外观、本地检索模型与数据备份恢复。 */
export function SettingsPage(): React.JSX.Element {
  const { message } = App.useApp()
  const client = useQueryClient()
  const [activeTab, setActiveTab] = useState('appearance')
  const query = useQuery({ queryKey: SETTINGS_QUERY_KEY, queryFn: getSettings })

  const saveTheme = useMutation({
    mutationFn: async (theme: ThemeMode) => {
      const current = query.data ?? (await getSettings())
      return saveSettings({ ...current, theme })
    },
    onMutate: async (theme) => {
      setStoredThemeMode(theme)
      await client.cancelQueries({ queryKey: SETTINGS_QUERY_KEY })
      const previous = client.getQueryData<AppSettings>(SETTINGS_QUERY_KEY)
      if (previous) {
        client.setQueryData<AppSettings>(SETTINGS_QUERY_KEY, { ...previous, theme })
      }
      return { previous }
    },
    onSuccess: (settings) => {
      client.setQueryData(SETTINGS_QUERY_KEY, settings)
      void message.success('外观设置已保存')
    },
    onError: (error: Error, _theme, context) => {
      if (context?.previous) {
        setStoredThemeMode(context.previous.theme)
        client.setQueryData(SETTINGS_QUERY_KEY, context.previous)
      }
      void message.error(error.message)
    }
  })

  const currentTheme: ThemeMode = query.data?.theme ?? getStoredThemeMode()

  const tabItems = [
    {
      key: 'appearance',
      label: (
        <span className="flex items-center gap-2">
          <BgColorsOutlined />
          <span>界面外观</span>
        </span>
      ),
      children: (
        <AsyncState
          loading={query.isLoading}
          error={query.error}
          onRetry={() => void query.refetch()}
        >
          <div className="w-full space-y-5 pt-2">
            <Card title="界面外观">
              <div className="space-y-2">
                <Typography.Text className="block text-sm">色彩主题</Typography.Text>
                <Segmented<ThemeMode>
                  value={currentTheme}
                  disabled={saveTheme.isPending}
                  options={themeOptions}
                  onChange={(theme) => saveTheme.mutate(theme)}
                />
              </div>
            </Card>

            <Alert
              type="info"
              showIcon
              title="本地隐私与服务安全"
              description="Loci 仅监听本机 127.0.0.1 回环地址。文档、索引和搜索均在本机处理。"
            />
          </div>
        </AsyncState>
      )
    },
    {
      key: 'models',
      label: (
        <span className="flex items-center gap-2">
          <SearchOutlined />
          <span>检索模型</span>
        </span>
      ),
      children: <EmbeddingModelsPanel />
    },
    {
      key: 'data',
      label: (
        <span className="flex items-center gap-2">
          <DatabaseOutlined />
          <span>数据备份与恢复</span>
        </span>
      ),
      children: (
        <div className="w-full space-y-4 pt-2">
          <DataTransferPanel />
          <ClearDataPanel />
        </div>
      )
    }
  ]

  return (
    <div className="w-full px-6 py-6 sm:px-8 sm:py-8">
      <PageHeader title="设置与数据" description="管理界面外观、本地检索模型与数据备份恢复。" />
      <Tabs
        activeKey={activeTab}
        onChange={setActiveTab}
        items={tabItems}
        type="card"
        className="mb-4"
      />
    </div>
  )
}
