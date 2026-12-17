import { describe, expect, it } from 'vitest'
import {
  extractGithubUrlScopePath,
  formatGithubSourceIdentity,
  parseGithubRepositoryUrl
} from '../github-url.js'

describe('parseGithubRepositoryUrl', () => {
  it('normalizes repository and nested URLs', () => {
    expect(parseGithubRepositoryUrl('https://github.com/vuejs/docs/tree/main/src')).toEqual({
      owner: 'vuejs',
      repo: 'docs',
      url: 'https://github.com/vuejs/docs',
      identity: 'github:vuejs/docs'
    })
    expect(parseGithubRepositoryUrl('https://github.com/VueJS/Docs.git')?.identity).toBe(
      'github:vuejs/docs'
    )
  })

  it('does not mistake GitHub product pages for repositories', () => {
    expect(parseGithubRepositoryUrl('https://github.com/search?q=loci')).toBeNull()
    expect(parseGithubRepositoryUrl('https://example.com/vuejs/docs')).toBeNull()
  })

  it('extracts normalized directory scope from tree and blob URLs', () => {
    expect(extractGithubUrlScopePath('https://github.com/vuejs/docs')).toBe('/')
    expect(extractGithubUrlScopePath('https://github.com/vuejs/docs/tree/main')).toBe('/')
    expect(extractGithubUrlScopePath('https://github.com/vuejs/docs/tree/main/docs/guide/')).toBe(
      '/docs/guide'
    )
    expect(
      extractGithubUrlScopePath('https://github.com/vuejs/docs/blob/main/docs/guide/intro.md')
    ).toBe('/docs/guide')
    expect(extractGithubUrlScopePath('https://github.com/vuejs/docs/blob/main/README.md')).toBe('/')
    expect(extractGithubUrlScopePath('https://example.com/vuejs/docs/tree/main/docs')).toBe('/')
  })

  it('formats scoped GitHub identities while preserving root compatibility', () => {
    const repo = parseGithubRepositoryUrl('https://github.com/vuejs/docs')!
    expect(formatGithubSourceIdentity(repo)).toBe('github:vuejs/docs')
    expect(formatGithubSourceIdentity(repo, '/')).toBe('github:vuejs/docs')
    expect(formatGithubSourceIdentity(repo, '/docs/')).toBe('github:vuejs/docs:/docs')
  })
})
