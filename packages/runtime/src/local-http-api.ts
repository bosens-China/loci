import type { IncomingMessage, ServerResponse } from 'node:http'
import { inspectSource } from '@loci/core'
import {
  DOCUMENT_SOURCE_DEFAULTS,
  EMBEDDING_MODEL_IDS,
  MAX_INCLUDE_PATH_LENGTH,
  MAX_INCLUDE_PATHS,
  extractGithubUrlScopePath,
  extractWebUrlScopePath,
  parseGithubRepositoryUrl
} from '@loci/shared'
import { z } from 'zod'
import type { LocalRuntime } from './local-runtime.js'
import { handleAgentIntegrations } from './local-http-agent.js'
import { handleDataTransfer } from './local-http-data-transfer.js'
import { handleUpdateApi, type UpdateApiOptions } from './local-http-update.js'
import type { createForegroundCrawls } from './local-http-crawls.js'
import { DocumentVersionConflict } from './document-mutation.js'
import { SearchPageChangedError } from './document-query.js'
import { RuntimeLockedError } from './runtime-lock.js'
import { json, readJson, safeClientError } from './local-http-response.js'

const DOCUMENT_JSON_MAX_BYTES = 16 * 1024 * 1024
const text = z.string().trim().min(1)
const strings = z.union([text, z.array(text).min(1)])
const number = z.number().int()
const optionalNumber = number.nullable().optional()
const documentFields = { title: text, content: z.string(), language: text.optional() }
const createDocument = z.strictObject({
  ...documentFields,
  path: text.optional(),
  url: z.httpUrl().optional()
})
const updateDocument = z.strictObject({ ...documentFields, expectedUpdatedAt: text }).partial()
const editSection = z.strictObject({
  action: z.enum(['add', 'update', 'delete']),
  sectionId: text.optional(),
  heading: text.optional(),
  level: number.min(1).max(6).optional(),
  content: z.string().optional(),
  expectedUpdatedAt: text.optional(),
  operationId: text.optional()
})
const source = z.strictObject({
  name: text.optional(),
  category: z.string().nullable().optional(),
  version: z.string().nullable().optional(),
  url: z.httpUrl(),
  kind: z.enum(['web', 'github']).optional(),
  mode: z.enum(['auto', 'http', 'browser']).optional(),
  pageLimit: number.optional(),
  scopePath: z.string().optional(),
  includePaths: z
    .array(z.string().max(MAX_INCLUDE_PATH_LENGTH * 3))
    .max(MAX_INCLUDE_PATHS)
    .nullable()
    .optional(),
  excludePathPattern: z.string().nullable().optional(),
  httpConcurrency: optionalNumber,
  browserConcurrency: optionalNumber,
  githubArchiveLimitMb: optionalNumber,
  githubMarkdownLimitMb: optionalNumber
})
const search = z.strictObject({
  queries: strings,
  libraryIds: z.array(text).optional(),
  pathPrefix: text.optional(),
  offset: number.optional(),
  limit: number.optional(),
  pageToken: z
    .string()
    .regex(/^[a-f0-9]{64}$/u)
    .optional(),
  tree: z.boolean().optional(),
  includeContent: z.boolean().optional()
})
const modelAction = z.strictObject({ id: z.enum(EMBEDDING_MODEL_IDS) })
const read = z.strictObject({
  libraryId: text.optional(),
  targets: strings,
  sectionId: text.optional(),
  offset: number.optional(),
  maxCharsPerFile: number.optional()
})
const settings = z.strictObject({
  theme: z.enum(['auto', 'light', 'dark']),
  httpConcurrency: number,
  browserConcurrency: number,
  maxRetries: number,
  batchIntervalSeconds: number,
  batchIntervalMaxSeconds: number,
  githubArchiveLimitMb: number,
  githubMarkdownLimitMb: number
})
const inspect = z.strictObject({
  url: z.httpUrl(),
  scopePath: text.optional(),
  includePaths: z
    .array(z.string().max(MAX_INCLUDE_PATH_LENGTH * 3))
    .max(MAX_INCLUDE_PATHS)
    .nullable()
    .optional(),
  excludePathPattern: text.nullable().optional(),
  includeItems: z.boolean().optional(),
  query: z.string().max(500).optional(),
  offset: number.min(0).optional(),
  limit: number.min(1).max(500).optional()
})

/** 前台 Web 与 CLI 直接调用相同的运行时方法，所有 JSON 输入首先经过边界校验。 */
export async function handleLocalApi(
  runtime: LocalRuntime,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  crawls: ReturnType<typeof createForegroundCrawls>,
  updateOptions?: UpdateApiOptions
): Promise<void> {
  const route = url.pathname
  const method = request.method
  const ok = (body: unknown, status = 200) => json(response, status, body)
  try {
    if (await handleUpdateApi(request, response, url, updateOptions)) return
    if (await handleAgentIntegrations(runtime, request, response, url)) return
    if (await handleDataTransfer(runtime, request, response, url, () => crawls.clear())) return
    if (route === '/api/categories') {
      if (method === 'GET') return ok(runtime.listCategories())
      if (method === 'POST') {
        const { name } = z.strictObject({ name: text }).parse(await readJson(request))
        return ok(runtime.createCategory(name), 201)
      }
    }
    const category = /^\/api\/categories\/([^/]+)$/u.exec(route)
    if (category && method === 'DELETE')
      return ok({ deleted: runtime.deleteCategory(decodeURIComponent(category[1])) })
    if (route === '/api/libraries') {
      if (method === 'GET')
        return ok(
          runtime.listLibraries({
            query: url.searchParams.get('query') ?? undefined,
            category: url.searchParams.get('category') ?? undefined,
            version: url.searchParams.get('version') ?? undefined
          })
        )
      if (method === 'POST')
        return ok(runtime.createSource(source.parse(await readJson(request))), 201)
    }
    if (method === 'POST' && route === '/api/inspect')
      return ok(await inspectSource(inspect.parse(await readJson(request))))
    if (method === 'POST' && route === '/api/search')
      return ok(await runtime.searchDocumentSections(search.parse(await readJson(request))))
    if (method === 'GET' && route === '/api/models') return ok(runtime.embeddings.list())
    if (method === 'POST' && route === '/api/models/install') {
      const { id } = modelAction.parse(await readJson(request))
      return ok(runtime.embeddings.start(id), 202)
    }
    if (method === 'POST' && route === '/api/models/cancel') {
      const { id } = modelAction.parse(await readJson(request))
      return ok(runtime.embeddings.cancel(id), 202)
    }
    if (method === 'POST' && route === '/api/read')
      return ok(runtime.readDocuments(read.parse(await readJson(request))))
    if (method === 'GET' && route === '/api/libraries/crawl-status')
      return ok(runtime.listLibraryCrawlStatuses())
    const document = /^\/api\/documents\/([^/]+)(\/sections)?$/u.exec(route)
    if (document) {
      const id = decodeURIComponent(document[1])
      if (!runtime.database.getDocumentSourceId(id)) return ok({ error: '文档不存在' }, 404)
      if (!document[2] && method === 'GET') return ok(runtime.getDocument(id))
      if (!document[2] && method === 'PUT')
        return ok(
          runtime.updateDocument(
            id,
            updateDocument.parse(await readJson(request, DOCUMENT_JSON_MAX_BYTES))
          )
        )
      if (document[2] && method === 'GET') return ok(runtime.listDocumentSections(id))
      if (document[2] && method === 'POST')
        return ok(
          runtime.editDocumentSection(
            id,
            editSection.parse(await readJson(request, DOCUMENT_JSON_MAX_BYTES))
          )
        )
    }
    const library =
      /^\/api\/libraries\/([^/]+)(?:\/(tree|documents|sync|pages|crawl|crawl-status|crawl\/cancel))?$/u.exec(
        route
      )
    if (library) {
      const id = decodeURIComponent(library[1])
      const action = library[2]
      if (!action && method === 'DELETE') {
        runtime.deleteLibrary(id)
        return ok({ deleted: true })
      }
      if (!action && method === 'GET') {
        const item = runtime.getLibrary(id)
        return item ? ok(item) : ok({ error: '文档库不存在' }, 404)
      }
      if (!runtime.database.hasSource(id)) return ok({ error: '文档库不存在' }, 404)
      if (!action && method === 'PUT') {
        const parsed = source.parse(await readJson(request))
        // 在锁与事务内保留未显式提交的 name 与 includePaths，避免锁外预读竞态覆写。
        return ok(
          runtime.updateSource(id, {
            ...DOCUMENT_SOURCE_DEFAULTS,
            ...parsed,
            includePaths: parsed.includePaths,
            scopePath:
              parsed.scopePath ??
              (parseGithubRepositoryUrl(parsed.url)
                ? extractGithubUrlScopePath(parsed.url)
                : extractWebUrlScopePath(parsed.url))
          })
        )
      }
      if (action === 'tree' && method === 'GET') {
        const queries = url.searchParams.getAll('queries')
        return ok(
          await runtime.getSearchLibraryTree(id, {
            parent: url.searchParams.get('parent') ?? undefined,
            depth: Number(url.searchParams.get('depth') ?? 1),
            queries: queries.length ? queries : undefined
          })
        )
      }
      if (action === 'crawl-status' && method === 'GET')
        return ok(runtime.getLibraryCrawlStatus(id))
      if (action === 'documents' && method === 'POST')
        return ok(
          runtime.createDocument(
            id,
            createDocument.parse(await readJson(request, DOCUMENT_JSON_MAX_BYTES))
          ),
          201
        )
      if (action === 'documents' && method === 'DELETE')
        return ok(
          runtime.deleteDocuments(
            id,
            z.strictObject({ targets: strings }).parse(await readJson(request)).targets
          )
        )
      if (action === 'sync' && method === 'POST') return ok(crawls.start(id), 202)
      if (action === 'pages' && method === 'POST')
        return ok(
          crawls.start(
            id,
            z.strictObject({ urls: z.array(z.httpUrl()).min(1) }).parse(await readJson(request))
              .urls
          ),
          202
        )
      if (action === 'crawl' && method === 'GET') return ok(crawls.get(id))
      if (action === 'crawl/cancel' && method === 'POST') return ok(crawls.cancel(id))
    }
    if (route === '/api/settings') {
      if (method === 'GET') return ok(runtime.database.getSettings())
      if (method === 'PUT') return ok(runtime.saveSettings(settings.parse(await readJson(request))))
    }
    ok({ error: '接口不存在' }, 404)
  } catch (error) {
    ok(
      {
        error:
          error instanceof z.ZodError
            ? error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(', ')
            : safeClientError(error)
      },
      error instanceof RuntimeLockedError ||
        error instanceof DocumentVersionConflict ||
        error instanceof SearchPageChangedError
        ? 409
        : 400
    )
  }
}
