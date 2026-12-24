import type { DatabaseSync } from 'node:sqlite'
import { formatGithubSourceIdentity, parseGithubRepositoryUrl } from '@loci/core'
import {
  APP_SETTINGS_LIMITS,
  DEFAULT_APP_SETTINGS,
  DEFAULT_LIBRARY_CATEGORY,
  DEFAULT_LIBRARY_VERSION
} from '@loci/shared'
import { DOCUMENT_SOURCE_DEFAULTS } from '@loci/core'
import { CATEGORY_COLUMN, VERSION_COLUMN } from './database-schema.js'
import { addColumn, hasColumn } from './sqlite.js'

/** 历史版本（v1..v21）增量列与约束迁移，仅在新旧跨度大时执行。 */
export function migrateDatabase(database: DatabaseSync, previousVersion = 0): void {
  if (previousVersion < 12 && hasColumn(database, 'app_settings', 'mcp_port')) {
    database.exec('ALTER TABLE app_settings DROP COLUMN mcp_port')
  }
  addColumn(
    database,
    'document_sources',
    'category',
    'TEXT REFERENCES categories(name) ON DELETE SET NULL'
  )
  addColumn(database, 'document_sources', 'version', 'TEXT')
  addColumn(database, 'document_sources', 'icon_url', 'TEXT')
  addColumn(
    database,
    'document_sources',
    'scope_path',
    `TEXT NOT NULL DEFAULT '${DOCUMENT_SOURCE_DEFAULTS.scopePath}'`
  )
  addColumn(database, 'document_sources', 'include_paths', 'TEXT')
  addColumn(database, 'document_sources', 'auto_name', 'INTEGER NOT NULL DEFAULT 0')
  addColumn(database, 'document_sources', 'exclude_path_pattern', 'TEXT')
  const hasLegacyConcurrency = hasColumn(database, 'document_sources', 'concurrency')
  if (
    addColumn(database, 'document_sources', 'http_concurrency', 'INTEGER') &&
    hasLegacyConcurrency
  ) {
    database.exec('UPDATE document_sources SET http_concurrency = concurrency')
  }
  if (
    addColumn(database, 'document_sources', 'browser_concurrency', 'INTEGER') &&
    hasLegacyConcurrency
  ) {
    database.exec('UPDATE document_sources SET browser_concurrency = concurrency')
  }
  addColumn(
    database,
    'app_settings',
    'http_concurrency',
    `INTEGER NOT NULL DEFAULT ${DEFAULT_APP_SETTINGS.httpConcurrency}`
  )
  addColumn(
    database,
    'app_settings',
    'browser_concurrency',
    `INTEGER NOT NULL DEFAULT ${DEFAULT_APP_SETTINGS.browserConcurrency}`
  )
  const addedCrawlDefaults = addColumn(
    database,
    'app_settings',
    'max_retries',
    `INTEGER NOT NULL DEFAULT ${DEFAULT_APP_SETTINGS.maxRetries}`
  )
  addColumn(
    database,
    'app_settings',
    'batch_interval_seconds',
    `INTEGER NOT NULL DEFAULT ${APP_SETTINGS_LIMITS.batchIntervalSeconds.disabled}`
  )
  addColumn(
    database,
    'app_settings',
    'batch_interval_max_seconds',
    `INTEGER NOT NULL DEFAULT ${APP_SETTINGS_LIMITS.batchIntervalSeconds.disabled}`
  )
  if (addedCrawlDefaults) {
    database.exec(
      `UPDATE app_settings SET browser_concurrency = ${DEFAULT_APP_SETTINGS.browserConcurrency} WHERE browser_concurrency = 2`
    )
  }
  addColumn(
    database,
    'document_sources',
    'document_kind',
    "TEXT NOT NULL DEFAULT 'web' CHECK (document_kind IN ('web', 'github'))"
  )
  addColumn(database, 'document_sources', 'source_identity', 'TEXT')
  addColumn(database, 'document_sources', 'github_archive_limit_mb', 'INTEGER')
  addColumn(database, 'document_sources', 'github_markdown_limit_mb', 'INTEGER')
  addColumn(database, 'document_sources', 'github_default_branch', 'TEXT')
  addColumn(database, 'document_sources', 'github_revision', 'TEXT')
  addColumn(database, 'document_sources', 'github_blocked_revision', 'TEXT')
  addColumn(database, 'document_sources', 'github_blocked_limit_kind', 'TEXT')
  addColumn(database, 'document_sources', 'github_blocked_limit_bytes', 'INTEGER')
  addColumn(
    database,
    'document_sources',
    'resolved_discovery',
    "TEXT CHECK (resolved_discovery IS NULL OR resolved_discovery IN ('github', 'llms', 'openapi', 'pages'))"
  )
  addColumn(database, 'documents', 'relative_path', 'TEXT')
  addColumn(database, 'documents', 'manual', 'INTEGER NOT NULL DEFAULT 0 CHECK (manual IN (0, 1))')
  addColumn(
    database,
    'app_settings',
    'github_archive_limit_mb',
    `INTEGER NOT NULL DEFAULT ${DEFAULT_APP_SETTINGS.githubArchiveLimitMb}`
  )
  addColumn(
    database,
    'app_settings',
    'github_markdown_limit_mb',
    `INTEGER NOT NULL DEFAULT ${DEFAULT_APP_SETTINGS.githubMarkdownLimitMb}`
  )
  database.exec(
    `UPDATE document_sources SET source_identity = hostname WHERE source_identity IS NULL`
  )
  if (previousVersion < 7) {
    database.exec(
      `UPDATE document_sources SET source_identity = hostname || '|' || scope_path
       WHERE document_kind = 'web'`
    )
  }
  database.exec('DROP INDEX IF EXISTS document_sources_cloud_origin')
  database.exec('DROP INDEX IF EXISTS document_sources_local_hostname')
  database.exec('DROP INDEX IF EXISTS document_sources_local_identity')
  // SQLite 更换列约束时保留原表与所有依赖其 ID 的旧版附加表。
  if (
    !database
      .prepare(
        "SELECT 1 FROM pragma_table_info('document_sources') WHERE name='category' AND [notnull]=1"
      )
      .get()
  ) {
    database.exec(`ALTER TABLE document_sources RENAME COLUMN category TO old_category;
      ALTER TABLE document_sources RENAME COLUMN version TO old_version;
      ALTER TABLE document_sources ADD COLUMN category ${CATEGORY_COLUMN};
      ALTER TABLE document_sources ADD COLUMN version ${VERSION_COLUMN};`)
    database
      .prepare(
        `UPDATE document_sources SET category=CASE WHEN old_category IS NULL OR trim(old_category) = '' THEN ? ELSE old_category END, version=coalesce(nullif(trim(old_version), ''), ?)`
      )
      .run(DEFAULT_LIBRARY_CATEGORY, DEFAULT_LIBRARY_VERSION)
    database.exec(
      'ALTER TABLE document_sources DROP COLUMN old_category; ALTER TABLE document_sources DROP COLUMN old_version'
    )
  }
  database.exec(
    `CREATE UNIQUE INDEX IF NOT EXISTS documents_relative_path
     ON documents(source_id, relative_path)
     WHERE relative_path IS NOT NULL`
  )
}

/**
 * v25 迁移：统一本地库可写模型，清理已退役的云端快照、审查模式及死列；
 * 旧云端行安全转换为本地库并保留规范 source_identity，撞键时仅对 version 追加唯一后缀消歧。
 */
export function migrateLegacyColumnsV25(database: DatabaseSync): void {
  addColumn(database, 'document_sources', 'include_paths', 'TEXT')
  addColumn(database, 'document_sources', 'auto_name', 'INTEGER NOT NULL DEFAULT 0')
  database.exec('DROP INDEX IF EXISTS document_sources_cloud_origin')
  database.exec('DROP INDEX IF EXISTS document_sources_local_hostname')
  database.exec('DROP INDEX IF EXISTS document_sources_local_identity')
  database.exec('DROP INDEX IF EXISTS document_sources_identity')

  const rows = database
    .prepare(
      `SELECT id, first_url, hostname, scope_path, document_kind, source_identity, version
       FROM document_sources ORDER BY created_at ASC, id ASC`
    )
    .all() as unknown as Array<{
    id: string
    first_url: string
    hostname: string
    scope_path: string
    document_kind: 'web' | 'github'
    source_identity: string | null
    version: string
  }>
  const seenKeys = new Set<string>()
  const updateIdentity = database.prepare(
    'UPDATE document_sources SET source_identity = ? WHERE id = ?'
  )
  const updateVersion = database.prepare('UPDATE document_sources SET version = ? WHERE id = ?')

  for (const row of rows) {
    let identity = row.source_identity?.trim() ?? ''
    if (!identity) {
      const repo = row.document_kind === 'github' ? parseGithubRepositoryUrl(row.first_url) : null
      identity = repo
        ? formatGithubSourceIdentity(repo, row.scope_path)
        : `${row.hostname.toLowerCase()}|${row.scope_path}`
      updateIdentity.run(identity, row.id)
    }
    let version = row.version
    let key = `${identity}\0${version}`
    if (seenKeys.has(key)) {
      const shortSuffix = `${version}-${row.id.slice(0, 8)}`
      version = seenKeys.has(`${identity}\0${shortSuffix}`) ? `${version}-${row.id}` : shortSuffix
      key = `${identity}\0${version}`
      updateVersion.run(version, row.id)
    }
    seenKeys.add(key)
  }

  const legacyColumns = [
    'schedule',
    'concurrency',
    'discovery_mode',
    'review_goal',
    'source_type',
    'cloud_server_url',
    'cloud_library_id',
    'cloud_revision',
    'cloud_auto_sync'
  ]
  for (const column of legacyColumns) {
    if (hasColumn(database, 'document_sources', column)) {
      database.exec(`ALTER TABLE document_sources DROP COLUMN ${column}`)
    }
  }
  database.exec(
    `CREATE UNIQUE INDEX IF NOT EXISTS document_sources_identity
     ON document_sources(source_identity, version)`
  )
}
