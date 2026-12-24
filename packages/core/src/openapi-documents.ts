import type { SourceCandidateItem, SourceOpenApiSummary } from '@loci/shared'
import {
  renderOpenApiOperationMarkdown,
  renderOpenApiOverviewMarkdown,
  renderOpenApiSchemaMarkdown
} from './openapi-markdown.js'
import {
  buildOpenApiCandidateItems,
  extractOpenApiSummary,
  filterPlannedOpenApiEntry,
  listOpenApiRawOperationsAndSchemas,
  readOpenApiTagDescriptions,
  type OpenApiProjectionFilter,
  type PlannedOpenApiEntry,
  type PlannedOpenApiOperation,
  type PlannedOpenApiSchema
} from './openapi-selection.js'
import { stringValue } from './openapi-values.js'
import type { OpenApiEntry } from './openapi.js'

export interface ProjectedOpenApiDocument {
  url: string
  title: string
  relativePath: string
  markdown: string
}

export interface OpenApiDocumentProjection {
  total: number
  documents: Iterable<ProjectedOpenApiDocument>
  summary: SourceOpenApiSummary
  candidateItems: SourceCandidateItem[]
}

export type OpenApiProjectionOptions = OpenApiProjectionFilter

/** 先构建稳定的逻辑路径规划与可选白名单/`$ref` 闭包，再按需逐篇渲染 Markdown。 */
export function createOpenApiDocumentProjection(
  entries: readonly OpenApiEntry[],
  options: OpenApiProjectionOptions = {}
): OpenApiDocumentProjection {
  const plans = planOpenApiEntries(entries)
  const filteredPlans = plans.map((plan) => ({
    plan,
    filtered: filterPlannedOpenApiEntry(plan, options)
  }))
  const total = filteredPlans.reduce(
    (count, item) =>
      count +
      (item.filtered.overviewIncluded ? 1 : 0) +
      item.filtered.operations.length +
      item.filtered.schemas.length,
    0
  )
  return {
    total,
    summary: extractOpenApiSummary(plans),
    candidateItems: buildOpenApiCandidateItems(plans),
    documents: projectFilteredPlans(filteredPlans)
  }
}

/** 兼容需要一次性数组的调用方。 */
export function projectOpenApiDocuments(
  entries: readonly OpenApiEntry[],
  options?: OpenApiProjectionOptions
): ProjectedOpenApiDocument[] {
  return [...createOpenApiDocumentProjection(entries, options).documents]
}

/** 构建稳定的逻辑路径规划，确保 `inspectSource` 与 `crawlOpenApiSource` 路径完全一致。 */
export function planOpenApiEntries(entries: readonly OpenApiEntry[]): PlannedOpenApiEntry[] {
  const roots = allocateRoots(entries)
  return entries.map((entry, index) => {
    const root = roots[index] ?? ''
    const { operations, schemas } = listOpenApiRawOperationsAndSchemas(entry.document)
    const tagDescriptions = readOpenApiTagDescriptions(entry.document)
    const usedNames = new Map<string, Set<string>>()

    const overviewPath = joinPath(root, 'index.md')
    const overviewLogicalPath = `/${overviewPath}`
    const overviewUrl = documentUrl(entry.url, overviewPath)

    const plannedOperations: PlannedOpenApiOperation[] = operations.map((operation) => {
      const tag = safeSegment(firstTag(operation.operation) ?? '未分组', '未分组')
      const bucket = usedNames.get(tag) ?? new Set<string>()
      usedNames.set(tag, bucket)
      const operationId = stringValue(operation.operation.operationId)
      const baseName = safeSegment(
        operationId ?? `${operation.method}-${operation.path}`,
        'interface'
      )
      const fallback = safeSegment(`${operation.method}-${operation.path}`, 'interface')
      const fileName = allocateFileName(baseName, fallback, bucket)
      const relativePath = joinPath(root, tag, fileName)
      const title =
        stringValue(operation.operation.summary) ??
        operationId ??
        `${operation.method} ${operation.path}`
      const description = stringValue(operation.operation.description)
      const tagDescription = tagDescriptions.get(tag)
      return {
        operation,
        tag,
        ...(tagDescription ? { tagDescription } : {}),
        ...(entry.groupName ? { group: entry.groupName } : {}),
        relativePath,
        logicalPath: `/${relativePath}`,
        title,
        ...(operationId ? { operationId } : {}),
        ...(description ? { description } : {}),
        url: documentUrl(entry.url, relativePath)
      }
    })

    const modelFolder = '数据模型'
    const modelNames = usedNames.get(modelFolder) ?? new Set<string>()
    usedNames.set(modelFolder, modelNames)
    const plannedSchemas: PlannedOpenApiSchema[] = schemas.map((schema) => {
      const baseName = safeSegment(schema.name, 'model')
      const fileName = allocateFileName(baseName, 'model', modelNames)
      const relativePath = joinPath(root, modelFolder, fileName)
      const description =
        typeof schema.schema === 'object' && schema.schema !== null
          ? stringValue((schema.schema as Record<string, unknown>).description)
          : undefined
      return {
        schema,
        ...(entry.groupName ? { group: entry.groupName } : {}),
        relativePath,
        logicalPath: `/${relativePath}`,
        ...(description ? { description } : {}),
        url: documentUrl(entry.url, relativePath)
      }
    })

    return {
      entry,
      root,
      overviewPath,
      overviewLogicalPath,
      overviewUrl,
      operations: plannedOperations,
      schemas: plannedSchemas,
      schemaMap: new Map(plannedSchemas.map((item) => [item.schema.name, item])),
      tagDescriptions
    }
  })
}

function* projectFilteredPlans(
  items: ReadonlyArray<{
    plan: PlannedOpenApiEntry
    filtered: ReturnType<typeof filterPlannedOpenApiEntry>
  }>
): Generator<ProjectedOpenApiDocument> {
  for (const { plan, filtered } of items) {
    if (filtered.overviewIncluded) {
      yield {
        url: plan.overviewUrl,
        title: plan.entry.title,
        relativePath: plan.overviewPath,
        markdown: renderOpenApiOverviewMarkdown(plan.entry.document)
      }
    }
    for (const op of filtered.operations) {
      yield {
        url: op.url,
        title: op.title,
        relativePath: op.relativePath,
        markdown: renderOpenApiOperationMarkdown(plan.entry.document, op.operation)
      }
    }
    for (const schema of filtered.schemas) {
      yield {
        url: schema.url,
        title: schema.schema.name,
        relativePath: schema.relativePath,
        markdown: renderOpenApiSchemaMarkdown(schema.schema.name, schema.schema.schema)
      }
    }
  }
}

function allocateRoots(entries: readonly OpenApiEntry[]): string[] {
  const used = new Set<string>()
  return entries.map((entry) => {
    if (!entry.groupName && entries.length === 1) return ''
    const base = safeSegment(entry.groupName ?? entry.title, 'OpenAPI')
    return allocateName(base, urlTail(entry.url), used)
  })
}

function allocateFileName(base: string, fallback: string, used: Set<string>): string {
  return `${allocateName(base, fallback, used)}.md`
}

function allocateName(base: string, fallback: string, used: Set<string>): string {
  const candidates = [base, `${base}-${fallback}`]
  for (const candidate of candidates) {
    if (!used.has(candidate)) {
      used.add(candidate)
      return candidate
    }
  }
  let index = 2
  while (used.has(`${base}-${fallback}-${index}`)) index += 1
  const name = `${base}-${fallback}-${index}`
  used.add(name)
  return name
}

function firstTag(operation: Record<string, unknown>): string | undefined {
  return Array.isArray(operation.tags)
    ? operation.tags.find((tag): tag is string => typeof tag === 'string' && Boolean(tag.trim()))
    : undefined
}

function safeSegment(input: string, fallback: string): string {
  const normalized = input
    .normalize('NFKC')
    .replace(/[\u0000-\u001f<>:"/\\|?*]+/gu, '-')
    .replace(/-+/gu, '-')
    .replace(/[. ]+$/gu, '')
    .replace(/^-+/gu, '')
    .trim()
    .slice(0, 120)
  const safe = normalized && normalized !== '.' && normalized !== '..' ? normalized : fallback
  return /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/iu.test(safe) ? `_${safe}` : safe
}

function joinPath(...segments: string[]): string {
  return segments.filter(Boolean).join('/')
}

function urlTail(input: string): string {
  const url = new URL(input)
  return safeSegment(url.pathname.split('/').filter(Boolean).at(-1) ?? 'OpenAPI', 'OpenAPI')
}

function documentUrl(sourceUrl: string, relativePath: string): string {
  const url = new URL(sourceUrl)
  url.hash = `loci-openapi=${encodeURIComponent(relativePath)}`
  return url.toString()
}
