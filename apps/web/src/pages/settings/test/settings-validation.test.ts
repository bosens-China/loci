import { describe, expect, it } from 'vitest'
import {
  validateBatchIntervalField,
  validateBatchIntervalMaxField,
  validateHostnameField
} from '../settings-validation'

describe('设置与域名策略共享边界校验', () => {
  it('拦截 1..99 非法批次间隔与超上限值，允许 0（禁用）及 100..3000 整数秒', () => {
    expect(validateBatchIntervalField(0, false)).toBeNull()
    expect(validateBatchIntervalField(100, false)).toBeNull()
    expect(validateBatchIntervalField(3000, false)).toBeNull()
    expect(validateBatchIntervalField(null, true)).toBeNull()
    expect(validateBatchIntervalField(null, false)).not.toBeNull()

    for (const invalid of [1, 50, 99, 3001, 3600, -5, 120.5]) {
      expect(validateBatchIntervalField(invalid, false)).not.toBeNull()
      expect(validateBatchIntervalField(invalid, true)).not.toBeNull()
    }
  })

  it('校验最小与最大批次间隔关系，与 @loci/shared isValidBatchIntervalRange 对齐', () => {
    expect(validateBatchIntervalMaxField(200, 500, false)).toBeNull()
    expect(validateBatchIntervalMaxField(500, 0, false)).toBeNull()
    expect(validateBatchIntervalMaxField(0, 500, false)).toBeNull()
    expect(validateBatchIntervalMaxField(200, null, true)).toBeNull()

    expect(validateBatchIntervalMaxField(500, 200, false)).not.toBeNull()
    expect(validateBatchIntervalMaxField(500, 200, true)).not.toBeNull()
    expect(validateBatchIntervalMaxField(100, 50, false)).not.toBeNull()
  })

  it('域名校验对齐 normalizeHostname：放行 localhost、内网 IP 与单段主机名，拒绝协议、端口与路径', () => {
    for (const valid of [
      'docs.example.com',
      ' Docs.Example.COM ',
      'localhost',
      '10.2.34.132',
      'intranet-docs',
      'example.xn--fiqs8s'
    ]) {
      expect(validateHostnameField(valid)).toBeNull()
    }

    for (const invalid of [
      '',
      '   ',
      'https://docs.example.com',
      'docs.example.com/guide',
      'docs.example.com:8080'
    ]) {
      expect(validateHostnameField(invalid)).not.toBeNull()
    }
  })
})
