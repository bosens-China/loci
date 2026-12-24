import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { createDatabase, databaseNeedsMigration, LOCI_SCHEMA_VERSION } from '../database.js'

describe('database lifecycle', () => {
  it('新库不创建已退役的 skill_installations 表，旧库遗留表可平滑兼容打开', () => {
    const root = mkdtempSync(join(tmpdir(), 'loci-skill-retire-'))
    const filename = join(root, 'loci.sqlite')
    try {
      const fresh = createDatabase(filename)
      fresh.close()
      const inspect = new DatabaseSync(filename)
      try {
        expect(
          inspect
            .prepare(
              "SELECT name FROM sqlite_master WHERE type='table' AND name='skill_installations'"
            )
            .get()
        ).toBeUndefined()
        inspect.exec(
          "CREATE TABLE skill_installations (id TEXT PRIMARY KEY, resolved_target TEXT NOT NULL) STRICT; INSERT INTO skill_installations VALUES ('legacy', '/old')"
        )
      } finally {
        inspect.close()
      }
      const reopened = createDatabase(filename)
      try {
        expect(reopened.schemaVersion).toBe(LOCI_SCHEMA_VERSION)
      } finally {
        reopened.close()
      }
      expect(databaseNeedsMigration(filename)).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('records the schema version and rejects a database from a newer client', () => {
    const directory = mkdtempSync(join(tmpdir(), 'loci-version-'))
    const filename = join(directory, 'future.sqlite')
    expect(databaseNeedsMigration(filename)).toBe(true)
    const current = createDatabase(filename)
    expect(current.schemaVersion).toBe(LOCI_SCHEMA_VERSION)
    current.close()
    expect(databaseNeedsMigration(filename)).toBe(false)

    const future = new DatabaseSync(filename)
    future.exec(`PRAGMA user_version = ${LOCI_SCHEMA_VERSION + 1}`)
    future.close()

    expect(() => createDatabase(filename)).toThrow()
    rmSync(directory, { recursive: true, force: true })
  })

  it('保留旧版审查库的正文、ID、FTS 索引和附加表', () => {
    const root = mkdtempSync(join(tmpdir(), 'loci-review-migration-'))
    const filename = join(root, 'loci.sqlite')
    try {
      const original = createDatabase(filename)
      const source = original.createSource({
        name: 'Legacy',
        url: 'https://legacy.test',
        mode: 'http',
        pageLimit: 1,
        httpConcurrency: null,
        browserConcurrency: null
      })
      original.saveDocument({
        sourceId: source.id,
        url: source.url,
        title: 'Stored',
        markdown: 'retained content',
        fetchMode: 'http',
        language: 'en',
        crawledAt: new Date().toISOString()
      })
      const id = original.listDocumentSummaries(source.id)[0]!.id
      original.close()
      const old = new DatabaseSync(filename)
      old.exec(
        "ALTER TABLE documents DROP COLUMN manual; ALTER TABLE document_sources ADD COLUMN discovery_mode TEXT NOT NULL DEFAULT 'site'; ALTER TABLE document_sources ADD COLUMN review_goal TEXT; ALTER TABLE document_sources ADD COLUMN schedule TEXT; ALTER TABLE document_sources ADD COLUMN source_type TEXT NOT NULL DEFAULT 'local'; PRAGMA user_version = 19; CREATE TABLE url_review_runs (id TEXT PRIMARY KEY, source_id TEXT REFERENCES document_sources(id) ON DELETE CASCADE)"
      )
      old.prepare('INSERT INTO url_review_runs VALUES (?,?)').run('review', source.id)
      old
        .prepare(
          "UPDATE document_sources SET discovery_mode='agent_review', review_goal='Legacy goal', schedule='0 1 * * *', source_type='cloud' WHERE id=?"
        )
        .run(source.id)
      old.close()
      const migrated = createDatabase(filename)
      try {
        expect(migrated.getDocument(id)?.content).toBe('retained content')
        expect(migrated.searchDocumentSummaries('retained', source.id)[0]?.id).toBe(id)
        expect(migrated.exportBackup().data.documents[0]).toMatchObject({ id, manual: 0 })
        expect(migrated.getSource(source.id).id).toBe(source.id)
        expect('discovery_mode' in migrated.exportBackup().data.sources[0]!).toBe(false)
        expect('source_type' in migrated.exportBackup().data.sources[0]!).toBe(false)
      } finally {
        migrated.close()
      }
      const check = new DatabaseSync(filename, { readOnly: true })
      try {
        expect(check.prepare('SELECT id FROM url_review_runs').get()?.id).toBe('review')
      } finally {
        check.close()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('清空全部文档源及其关联数据但保留设置', () => {
    const database = createDatabase(':memory:')
    try {
      for (const [name, url] of [
        ['React', 'https://react.dev'],
        ['Vue', 'https://vuejs.org']
      ]) {
        const source = database.createSource({
          name,
          url,
          mode: 'http',
          pageLimit: 100,
          httpConcurrency: null,
          browserConcurrency: null
        })
        database.saveDocument({
          sourceId: source.id,
          url,
          title: name,
          markdown: `# ${name} Components`,
          language: 'en',
          fetchMode: 'http',
          crawledAt: new Date().toISOString()
        })
        database.startCrawlRun(source.id)
      }

      const settings = database.getSettings()
      expect(database.clearSources()).toBe(2)
      expect(database.listSources()).toEqual([])
      expect(database.listDocuments()).toEqual([])
      expect(database.searchDocuments('Components')).toEqual([])
      expect(database.listCrawlHistory()).toEqual([])
      expect(database.getSettings()).toEqual(settings)
    } finally {
      database.close()
    }
  })

  it('migrates existing settings and document source tables', () => {
    const directory = mkdtempSync(join(tmpdir(), 'loci-'))
    const filename = join(directory, 'legacy.sqlite')
    const legacy = new DatabaseSync(filename)
    legacy.exec(`
      CREATE TABLE document_sources (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, first_url TEXT NOT NULL, hostname TEXT NOT NULL,
        fetch_mode TEXT NOT NULL, page_limit INTEGER NOT NULL, schedule TEXT, concurrency INTEGER,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      ) STRICT;
      CREATE TABLE app_settings (
        id INTEGER PRIMARY KEY, mcp_port INTEGER NOT NULL CHECK (mcp_port BETWEEN 1024 AND 65535), theme TEXT NOT NULL,
        http_concurrency INTEGER NOT NULL, browser_concurrency INTEGER NOT NULL
      ) STRICT;
      INSERT INTO app_settings VALUES (1, 37373, 'auto', 9, 2);
      INSERT INTO document_sources VALUES (
        'legacy-source', 'Legacy', 'https://example.com', 'example.com', 'auto', 1000, NULL, 5,
        '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
      );
    `)
    legacy.close()

    const database = createDatabase(filename)
    try {
      expect(database.getSettings()).toMatchObject({
        httpConcurrency: 9,
        browserConcurrency: 5,
        maxRetries: 3,
        batchIntervalSeconds: 0
      })
      expect(
        database.createSource({
          name: 'Vue',
          url: 'https://vuejs.org',
          mode: 'auto',
          pageLimit: 1000,
          httpConcurrency: null,
          browserConcurrency: null
        })
      ).toMatchObject({ httpConcurrency: null, browserConcurrency: null, iconUrl: null })
      expect(database.listSources().find((source) => source.id === 'legacy-source')).toMatchObject({
        httpConcurrency: 5,
        browserConcurrency: 5,
        excludePathPattern: null,
        resolvedDiscovery: null
      })
    } finally {
      database.close()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('把旧版 hostname 标识迁移为 hostname 与收录范围组合', () => {
    const directory = mkdtempSync(join(tmpdir(), 'loci-scope-'))
    const filename = join(directory, 'scope.sqlite')
    const initial = createDatabase(filename)
    const root = initial.createSource({
      name: 'Vite',
      url: 'https://vite.dev/guide',
      mode: 'http',
      pageLimit: 100,
      scopePath: '/',
      httpConcurrency: null,
      browserConcurrency: null
    })
    initial.close()

    const legacy = new DatabaseSync(filename)
    legacy.exec(`UPDATE document_sources SET source_identity = hostname; PRAGMA user_version = 6`)
    legacy.close()

    const migrated = createDatabase(filename)
    try {
      const api = migrated.createSource({
        name: 'Vite API',
        url: 'https://vite.dev/api',
        mode: 'http',
        pageLimit: 100,
        scopePath: '/api',
        httpConcurrency: null,
        browserConcurrency: null
      })
      expect(api.id).not.toBe(root.id)
      expect(
        migrated.createSource({
          name: 'Vite Duplicate',
          url: 'https://vite.dev/start',
          mode: 'http',
          pageLimit: 100,
          scopePath: '/',
          httpConcurrency: null,
          browserConcurrency: null
        }).id
      ).toBe(root.id)
    } finally {
      migrated.close()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('v25 迁移对同源同版本本地库与旧云端库通过 version 消歧，后续改名与刷新均不冲突且保留正文', () => {
    const directory = mkdtempSync(join(tmpdir(), 'loci-v25-collision-'))
    const filename = join(directory, 'collision.sqlite')
    try {
      const initial = createDatabase(filename)
      const local = initial.createSource({
        name: 'React Local',
        url: 'https://react.dev/',
        mode: 'http',
        pageLimit: 100,
        scopePath: '/',
        httpConcurrency: null,
        browserConcurrency: null
      })
      initial.saveDocument({
        sourceId: local.id,
        url: 'https://react.dev/local',
        title: 'Local',
        markdown: 'local body',
        language: 'en',
        fetchMode: 'http',
        crawledAt: '2026-01-01T00:00:00.000Z'
      })
      initial.close()

      const raw = new DatabaseSync(filename)
      try {
        raw.exec(`
          DROP INDEX document_sources_identity;
          ALTER TABLE document_sources ADD COLUMN source_type TEXT NOT NULL DEFAULT 'local';
          ALTER TABLE document_sources ADD COLUMN cloud_server_url TEXT;
          ALTER TABLE document_sources ADD COLUMN cloud_library_id TEXT;
          INSERT INTO document_sources (
            id, name, auto_name, category, version, first_url, hostname, fetch_mode, page_limit,
            scope_path, document_kind, source_identity, source_type, cloud_server_url, cloud_library_id,
            created_at, updated_at
          ) VALUES (
            'cloud-12345678', 'React Cloud', 0, '未分类', 'latest', 'https://react.dev/', 'react.dev',
            'http', 100, '/', 'web', NULL, 'cloud', 'https://archive.test', 'lib-1',
            '2099-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z'
          );
          INSERT INTO documents (id, source_id, title, url, crawled_at, markdown, language, fetch_mode, manual)
          VALUES ('doc-cloud', 'cloud-12345678', 'Cloud', 'https://react.dev/cloud', '2026-01-02T00:00:00.000Z', 'cloud body', 'en', 'http', 0);
          PRAGMA user_version = 24;
        `)
      } finally {
        raw.close()
      }

      const migrated = createDatabase(filename)
      try {
        expect(migrated.getDocument('doc-cloud')?.content).toBe('cloud body')
        const cloud = migrated.getSource('cloud-12345678')
        expect(cloud.version).toBe('latest-cloud-12')
        const renamed = migrated.updateSource('cloud-12345678', {
          name: 'React Cloud Renamed',
          url: cloud.url,
          mode: cloud.mode,
          pageLimit: cloud.pageLimit,
          scopePath: cloud.scopePath,
          httpConcurrency: cloud.httpConcurrency,
          browserConcurrency: cloud.browserConcurrency,
          version: cloud.version
        })
        expect(renamed.name).toBe('React Cloud Renamed')
        migrated.updateResolvedSource(
          'cloud-12345678',
          cloud.url,
          'http',
          null,
          undefined,
          'pages',
          'React Cloud Refreshed'
        )
        expect(migrated.getDocument('doc-cloud')?.content).toBe('cloud body')
        expect(migrated.getSource(local.id).version).toBe('latest')
      } finally {
        migrated.close()
      }
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
