import type { AppSettings } from '@loci/shared'
import { request } from './client'

/** 获取应用全局设置。 */
export const getSettings = async (): Promise<AppSettings> => {
  const { data } = await request.get<AppSettings>('/api/settings')
  return data
}

/** 保存应用全局设置。 */
export const saveSettings = async (settings: AppSettings): Promise<AppSettings> => {
  const { data } = await request.put<AppSettings>('/api/settings', settings)
  return data
}
