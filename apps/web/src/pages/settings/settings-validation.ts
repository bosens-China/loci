import {
  APP_SETTINGS_LIMITS,
  isValidBatchIntervalRange,
  isValidBatchIntervalSeconds,
  normalizeHostname
} from '@loci/shared'

/**
 * 校验单个批次间隔毫秒数字段（全局设置必填，域名策略允许留空为 null）：
 * 仅允许 0（禁用）或 APP_SETTINGS_LIMITS.batchIntervalSeconds.min..max 之间的整数毫秒，拦截 1..99 等非法区间。
 */
export function validateBatchIntervalField(value: unknown, allowNull = false): string | null {
  if (value === null || value === undefined || value === '') {
    return allowNull ? null : '请输入数值'
  }
  if (!isValidBatchIntervalSeconds(value)) {
    const { disabled, min, max } = APP_SETTINGS_LIMITS.batchIntervalSeconds
    return `须为 ${disabled}（禁用）或 ${min}~${max} 之间的整数毫秒`
  }
  return null
}

/**
 * 校验批次最大间隔毫秒数字段：先校验自身范围，再按共享契约校验与最小间隔的区间关系。
 */
export function validateBatchIntervalMaxField(
  minValue: unknown,
  maxValue: unknown,
  allowNull = false
): string | null {
  const singleError = validateBatchIntervalField(maxValue, allowNull)
  if (singleError) return singleError

  const effectiveMin = minValue ?? APP_SETTINGS_LIMITS.batchIntervalSeconds.disabled
  const effectiveMax = maxValue ?? APP_SETTINGS_LIMITS.batchIntervalSeconds.disabled
  if (
    isValidBatchIntervalSeconds(effectiveMin) &&
    isValidBatchIntervalSeconds(effectiveMax) &&
    !isValidBatchIntervalRange(effectiveMin, effectiveMax)
  ) {
    return '最大批次间隔不能小于最小批次间隔'
  }
  return null
}

/** 复用 @loci/shared 的 normalizeHostname 校验域名，支持 localhost、内网 IP、多级子域与国际化域名。 */
export function validateHostnameField(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) {
    return '请输入域名'
  }
  try {
    normalizeHostname(value)
    return null
  } catch (error) {
    return error instanceof Error ? error.message : '域名格式不正确'
  }
}
