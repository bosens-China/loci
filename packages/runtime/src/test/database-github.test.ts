import { describe, expect, it } from 'vitest'
import { createDatabase } from '../database.js'

describe('database GitHub sources', () => {
  it('允许同一 GitHub 域名的不同仓库，并事务性替换仓库文档快照', () => {
    const database = createDatabase(':memory:')
    try {
      const defaults = {
        mode: 'auto' as const,
        pageLimit: 1000,
        scopePath: '/',
        httpConcurrency: null,
        browserConcurrency: null,
        githubArchiveLimitMb: null,
        githubMarkdownLimitMb: null
      }
      const vue = database.createSource({
        ...defaults,
        name: 'Vue Docs',
        url: 'https://github.com/vuejs/docs/tree/main/src'
      })
      database.createSource({
        ...defaults,
        name: 'Vite Docs',
        url: 'https://github.com/vitejs/vite'
      })
      expect(database.listSources()).toHaveLength(2)
      expect(vue).toMatchObject({
        url: 'https://github.com/vuejs/docs',
        kind: 'github',
        scopePath: '/'
      })
      expect(
        database.createSource({
          ...defaults,
          name: 'Duplicate',
          url: 'https://github.com/VueJS/Docs.git'
        })
      ).toMatchObject({ id: vue.id, name: 'Vue Docs' })

      database.replaceSourceDocuments(vue.id, [
        {
          sourceId: vue.id,
          title: 'old.md',
          url: 'https://github.com/vuejs/docs/blob/old/guide/old.md',
          relativePath: 'guide/old.md',
          markdown: '# Old',
          language: 'und',
          fetchMode: 'http',
          crawledAt: new Date().toISOString()
        }
      ])
      database.replaceSourceDocuments(vue.id, [
        {
          sourceId: vue.id,
          title: 'new.md',
          url: 'https://github.com/vuejs/docs/blob/new/guide/new.md',
          relativePath: 'guide/new.md',
          markdown: '# New',
          language: 'und',
          fetchMode: 'http',
          crawledAt: new Date().toISOString()
        }
      ])
      expect(database.listDocuments()).toMatchObject([{ title: 'new.md', folder: 'guide' }])
      expect(database.searchDocuments('Old')).toEqual([])

      database.updateResolvedSource(
        vue.id,
        vue.url,
        'http',
        null,
        {
          defaultBranch: 'main',
          revision: 'new'
        },
        'github'
      )
      expect(database.getSourceConfig(vue.id)).toMatchObject({
        githubDefaultBranch: 'main',
        githubRevision: 'new'
      })
      expect(database.listSources()[0]?.resolvedDiscovery).toBe('github')

      expect(() =>
        database.createSource({
          ...defaults,
          kind: 'web',
          name: 'Wrong kind',
          url: 'https://github.com/vuejs/core'
        })
      ).toThrow()
      const runId = database.startCrawlRun(vue.id)
      database.finishCrawlRun(
        runId,
        'completed',
        {
          queued: 1,
          processed: 1,
          succeeded: 0,
          failed: 1,
          limitReached: false,
          failures: [
            {
              url: 'https://github.com/vuejs/docs/blob/new/lfs.md',
              reason: 'git_lfs_unsupported',
              message: 'Git LFS Markdown 不受支持',
              retryable: false
            }
          ]
        },
        null
      )
      expect(database.listCrawlFailures(runId)[0]?.reason).toBe('git_lfs_unsupported')
    } finally {
      database.close()
    }
  })

  it('支持 GitHub 子目录 scopePath 与排除规则持久化、身份区分、缩范围裁剪及旧备份兼容', async () => {
    const database = createDatabase(':memory:')
    try {
      const defaults = {
        mode: 'auto' as const,
        pageLimit: 1000,
        httpConcurrency: null,
        browserConcurrency: null,
        githubArchiveLimitMb: null,
        githubMarkdownLimitMb: null
      }
      // 未显式传 scopePath 时从 /tree/<ref>/<subpath> 自动推导目录范围。
      const scoped = database.createSource({
        ...defaults,
        name: 'Vue Src Docs',
        url: 'https://github.com/vuejs/docs/tree/main/src/guide',
        excludePathPattern: '^/src/guide/legacy'
      })
      const rootRepo = database.createSource({
        ...defaults,
        name: 'Vue Root Docs',
        url: 'https://github.com/vuejs/docs',
        scopePath: '/'
      })

      expect(scoped).toMatchObject({
        url: 'https://github.com/vuejs/docs',
        kind: 'github',
        scopePath: '/src/guide',
        excludePathPattern: '^/src/guide/legacy'
      })
      expect(rootRepo).toMatchObject({
        url: 'https://github.com/vuejs/docs',
        kind: 'github',
        scopePath: '/'
      })
      // 同一仓库的根目录与子目录库可以共存，且根目录保持旧版 github:owner/repo 身份。
      expect(database.listSources()).toHaveLength(2)

      database.replaceSourceDocuments(rootRepo.id, [
        {
          sourceId: rootRepo.id,
          title: 'Root Readme',
          url: 'https://github.com/vuejs/docs/blob/rev1/README.md',
          relativePath: 'README.md',
          markdown: '# Root',
          language: 'en',
          fetchMode: 'http',
          crawledAt: new Date().toISOString()
        },
        {
          sourceId: rootRepo.id,
          title: 'Docs Intro',
          url: 'https://github.com/vuejs/docs/blob/rev1/docs/intro.md',
          relativePath: 'docs/intro.md',
          markdown: '# Intro',
          language: 'en',
          fetchMode: 'http',
          crawledAt: new Date().toISOString()
        },
        {
          sourceId: rootRepo.id,
          title: 'Docs Legacy',
          url: 'https://github.com/vuejs/docs/blob/rev1/docs/legacy/old.md',
          relativePath: 'docs/legacy/old.md',
          markdown: '# Legacy',
          language: 'en',
          fetchMode: 'http',
          crawledAt: new Date().toISOString()
        }
      ])
      database.updateResolvedSource(
        rootRepo.id,
        rootRepo.url,
        'http',
        null,
        { defaultBranch: 'main', revision: 'rev1' },
        'github'
      )

      // 收窄 GitHub scopePath 并增加排除规则后，越界与被排除文档同步移除且重置 githubRevision。
      database.updateSource(rootRepo.id, {
        ...defaults,
        name: rootRepo.name,
        url: rootRepo.url,
        scopePath: '/docs',
        excludePathPattern: '^/docs/legacy'
      })
      expect(database.getSourceConfig(rootRepo.id)).toMatchObject({
        scopePath: '/docs',
        excludePathPattern: '^/docs/legacy',
        githubRevision: null
      })
      expect(database.listDocumentSummaries(rootRepo.id).map((doc) => doc.relativePath)).toEqual([
        'docs/intro.md'
      ])

      // 备份导出与导入保留 GitHub 子目录范围与排除规则。
      const archive = await database.exportBackupArchive()
      const restored = createDatabase(':memory:')
      try {
        await restored.importBackupArchive(archive, { replaceAll: true })
        expect(restored.listSources()).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              id: scoped.id,
              scopePath: '/src/guide',
              excludePathPattern: '^/src/guide/legacy'
            }),
            expect.objectContaining({
              id: rootRepo.id,
              scopePath: '/docs',
              excludePathPattern: '^/docs/legacy'
            })
          ])
        )
      } finally {
        restored.close()
      }
    } finally {
      database.close()
    }
  })
})
