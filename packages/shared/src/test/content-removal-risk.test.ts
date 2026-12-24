import { describe, expect, it } from 'vitest'
import {
  getDocumentContentRemovalRisk,
  getSourcePatchContentRemovalRisk
} from '../content-removal-risk.js'

const documentLocation = {
  kind: 'web' as const,
  url: 'https://example.com/docs',
  scopePath: '/docs',
  excludePathPattern: null
}

describe('正文删除风险', () => {
  it.each([
    ['保持来源与扩大范围', { ...documentLocation, scopePath: '/' }, null],
    ['收窄范围', { ...documentLocation, scopePath: '/docs/api' }, 'scope_narrowed'],
    [
      '新增排除规则',
      { ...documentLocation, excludePathPattern: '^/docs/legacy' },
      'exclusion_changed'
    ],
    [
      '切换 hostname',
      { ...documentLocation, url: 'https://other.example.com/docs' },
      'source_changed'
    ],
    [
      '切换 GitHub 仓库',
      { kind: 'github' as const, url: 'https://github.com/example/other', scopePath: '/' },
      'source_changed'
    ]
  ])('%s 时返回正确风险', (_name, next, expected) => {
    expect(getDocumentContentRemovalRisk(documentLocation, next)).toBe(expected)
  })

  it('清空已有排除规则或仅改变 GitHub 仓库大小写不会误报为正文删除', () => {
    expect(
      getDocumentContentRemovalRisk(
        { ...documentLocation, excludePathPattern: '^/docs/legacy' },
        documentLocation
      )
    ).toBeNull()
    expect(
      getDocumentContentRemovalRisk(
        { kind: 'github', url: 'https://github.com/vuejs/docs', scopePath: '/' },
        { kind: 'github', url: 'https://github.com/VueJS/Docs/tree/main/src', scopePath: '/' }
      )
    ).toBeNull()
    expect(
      getSourcePatchContentRemovalRisk(
        { kind: 'github', url: 'https://github.com/vuejs/docs', scopePath: '/' },
        { scopePath: '/docs' }
      )
    ).toBe('scope_narrowed')
    expect(
      getSourcePatchContentRemovalRisk(documentLocation, { includePaths: ['/docs/api'] })
    ).toBe('selection_changed')
    expect(
      getSourcePatchContentRemovalRisk(
        { ...documentLocation, includePaths: ['/docs/api'] },
        { includePaths: ['/docs/api', '/docs/guide'] }
      )
    ).toBeNull()
    expect(
      getSourcePatchContentRemovalRisk(
        { ...documentLocation, includePaths: ['/docs/api'] },
        { includePaths: null }
      )
    ).toBeNull()
    expect(
      getSourcePatchContentRemovalRisk(
        { ...documentLocation, includePaths: ['/docs/api', '/docs/guide'] },
        { includePaths: ['/docs/api'] }
      )
    ).toBe('selection_changed')
  })
})
