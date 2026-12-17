import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { LOCI_DATABASE_SCHEMA } from '../database-schema.js'
import { createDrizzleDatabase } from '../drizzle-database.js'
import { createHostnameCrawlPolicyDatabase } from '../hostname-crawl-policy-database.js'
import { createSettingsDatabase, initializeSettings } from '../settings-database.js'

describe('Drizzle 数据库访问层', () => {
  it('与原生 SQL 复用同一个 node:sqlite 连接并互相观察写入', () => {
    const sqlite = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true })
    try {
      sqlite.exec(LOCI_DATABASE_SCHEMA)
      const drizzleDatabase = createDrizzleDatabase(sqlite)
      initializeSettings(drizzleDatabase)
      const settings = createSettingsDatabase(drizzleDatabase)
      const policies = createHostnameCrawlPolicyDatabase(drizzleDatabase)

      settings.saveSettings({ ...settings.getSettings(), theme: 'dark' })
      const nativeSettings = sqlite
        .prepare('SELECT theme FROM app_settings WHERE id = 1')
        .get() as unknown as { theme: string }
      expect(nativeSettings.theme).toBe('dark')

      policies.saveHostnameCrawlPolicy({
        hostname: 'docs.example.com',
        httpConcurrency: 4,
        browserConcurrency: 2,
        batchIntervalMinSeconds: null,
        batchIntervalMaxSeconds: null
      })
      sqlite
        .prepare('UPDATE hostname_crawl_policies SET http_concurrency = ? WHERE hostname = ?')
        .run(6, 'docs.example.com')
      expect(policies.getHostnameCrawlPolicy('docs.example.com')?.httpConcurrency).toBe(6)
    } finally {
      sqlite.close()
    }
  })
})
