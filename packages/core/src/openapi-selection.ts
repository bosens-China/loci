import {
  createPathExclusionMatcher,
  isLogicalPathInScope,
  isPathIncluded,
  normalizeIncludePaths,
  parseOpenApiUrlHint,
  type SourceCandidateItem,
  type SourceOpenApiGroup,
  type SourceOpenApiSummary,
  type SourceOpenApiTag
} from '@loci/shared'
import {
  listOpenApiOperations,
  listOpenApiSchemas,
  type OpenApiOperation,
  type OpenApiSchema
} from './openapi-markdown.js'
import { collectReferencedSchemaNames, parseLocalSchemaRefName } from './openapi-refs.js'
import { objectValue, stringValue } from './openapi-values.js'
import type { OpenApiDocument, OpenApiEntry } from './openapi.js'

export { collectReferencedSchemaNames, parseLocalSchemaRefName }

export interface OpenApiProjectionFilter {
  baseUrl?: string
  scopePath?: string
  includePaths?: readonly string[] | null
  excludePathPattern?: string | null
}

export interface PlannedOpenApiOperation {
  operation: OpenApiOperation
  tag: string
  tagDescription?: string
  group?: string
  relativePath: string
  logicalPath: string
  title: string
  operationId?: string
  description?: string
  url: string
}

export interface PlannedOpenApiSchema {
  schema: OpenApiSchema
  group?: string
  relativePath: string
  logicalPath: string
  description?: string
  url: string
}

export interface PlannedOpenApiEntry {
  entry: OpenApiEntry
  root: string
  overviewPath: string
  overviewLogicalPath: string
  overviewUrl: string
  operations: PlannedOpenApiOperation[]
  schemas: PlannedOpenApiSchema[]
  schemaMap: Map<string, PlannedOpenApiSchema>
  tagDescriptions: Map<string, string>
}

export interface FilteredOpenApiPlan {
  overviewIncluded: boolean
  operations: PlannedOpenApiOperation[]
  schemas: PlannedOpenApiSchema[]
}

/** 提取所有 OpenAPI 分组与全量 Tag 统计（不做 25 条截断）。 */
export function extractOpenApiSummary(plans: readonly PlannedOpenApiEntry[]): SourceOpenApiSummary {
  const groups: SourceOpenApiGroup[] = []
  const tags: SourceOpenApiTag[] = []
  let operationCount = 0
  let schemaCount = 0

  for (const plan of plans) {
    const info = objectValue(plan.entry.document.info)
    const groupTitle = plan.entry.productTitle ?? stringValue(info?.title)
    const groupVersion = plan.entry.version ?? stringValue(info?.version)
    const groupDescription = plan.entry.description ?? stringValue(info?.description)
    const groupName = plan.entry.groupName ?? plan.root ?? (groupTitle || 'default')

    groups.push({
      name: groupName,
      url: plan.entry.url,
      ...(groupTitle ? { title: groupTitle } : {}),
      ...(groupVersion ? { version: groupVersion } : {}),
      ...(groupDescription ? { description: groupDescription } : {}),
      operationCount: plan.operations.length,
      schemaCount: plan.schemas.length
    })
    operationCount += plan.operations.length
    schemaCount += plan.schemas.length

    const tagCounts = new Map<string, { count: number; path: string; description?: string }>()
    for (const op of plan.operations) {
      const existing = tagCounts.get(op.tag)
      if (existing) {
        existing.count += 1
      } else {
        const tagPath = plan.root ? `/${plan.root}/${op.tag}` : `/${op.tag}`
        tagCounts.set(op.tag, {
          count: 1,
          path: tagPath,
          ...(op.tagDescription ? { description: op.tagDescription } : {})
        })
      }
    }
    for (const [name, data] of tagCounts.entries()) {
      tags.push({
        name,
        ...(data.description ? { description: data.description } : {}),
        ...(plan.entry.groupName ? { group: plan.entry.groupName } : {}),
        count: data.count,
        path: data.path
      })
    }
  }

  return { groups, tags, operationCount, schemaCount }
}

/** 将单个 OpenAPI 条目规划转化为供两级探测暴露的候选清单。 */
export function buildOpenApiCandidateItems(
  plans: readonly PlannedOpenApiEntry[]
): SourceCandidateItem[] {
  const items: SourceCandidateItem[] = []
  for (const plan of plans) {
    items.push({
      path: plan.overviewLogicalPath,
      title: plan.entry.title,
      url: plan.overviewUrl,
      kind: 'overview',
      ...(plan.entry.groupName ? { group: plan.entry.groupName } : {}),
      ...(plan.entry.description ? { description: plan.entry.description } : {})
    })
    for (const op of plan.operations) {
      items.push({
        path: op.logicalPath,
        title: op.title,
        url: op.url,
        kind: 'operation',
        ...(op.group ? { group: op.group } : {}),
        tag: op.tag,
        method: op.operation.method,
        apiPath: op.operation.path,
        ...(op.operationId ? { operationId: op.operationId } : {}),
        ...(op.description ? { description: op.description } : {})
      })
    }
    for (const schema of plan.schemas) {
      items.push({
        path: schema.logicalPath,
        title: schema.schema.name,
        url: schema.url,
        kind: 'schema',
        ...(schema.group ? { group: schema.group } : {}),
        tag: '数据模型',
        ...(schema.description ? { description: schema.description } : {})
      })
    }
  }
  return items
}

/** 根据筛选规则计算单个 OpenAPI 条目应保留的概览、接口及递归 `$ref` 依赖模型闭包。 */
export function filterPlannedOpenApiEntry(
  plan: PlannedOpenApiEntry,
  filter: OpenApiProjectionFilter
): FilteredOpenApiPlan {
  const includePaths = normalizeIncludePaths(filter.includePaths)
  const scopePath = filter.scopePath?.trim() || '/'
  const isExcluded = createPathExclusionMatcher(filter.excludePathPattern)
  const hasFilter = Boolean(includePaths?.length || scopePath !== '/' || isExcluded)

  if (!hasFilter) {
    return {
      overviewIncluded: true,
      operations: plan.operations,
      schemas: plan.schemas
    }
  }

  const baseUrl = filter.baseUrl ?? plan.entry.url
  const rootPrefix = plan.root ? `/${plan.root}/` : ''
  const matchesTarget = (logicalPath: string, url: string, tag?: string): boolean => {
    const logicalUrl = toEncodedLogicalUrl(baseUrl, logicalPath)
    if (isExcluded && (isExcluded(url) || isExcluded(logicalUrl))) return false
    // 兼容省略单分组前缀（如 /all）的接口级/模块级路径写法。
    const unrootedPath =
      rootPrefix && logicalPath.startsWith(rootPrefix)
        ? logicalPath.slice(rootPrefix.length - 1)
        : undefined
    if (scopePath !== '/') {
      const inScope =
        isLogicalPathInScope(logicalPath, scopePath) ||
        (unrootedPath !== undefined && isLogicalPathInScope(unrootedPath, scopePath)) ||
        (tag !== undefined && isLogicalPathInScope(`/${tag}`, scopePath))
      if (!inScope) return false
    }
    if (includePaths?.length) {
      const included =
        isPathIncluded(logicalPath, includePaths) ||
        (unrootedPath !== undefined && isPathIncluded(unrootedPath, includePaths)) ||
        (tag !== undefined && isPathIncluded(`/${tag}`, includePaths))
      if (!included) return false
    }
    return true
  }

  const selectedOperations = plan.operations.filter((op) =>
    matchesTarget(op.logicalPath, op.url, op.tag)
  )

  const explicitlySelectedSchemas = plan.schemas.filter((schema) =>
    matchesTarget(schema.logicalPath, schema.url, '数据模型')
  )
  // 若仅按 Tag/接口筛选，explicitlySelectedSchemas 为空；若全量排除后存活接口引用了 DTO，闭包也会自动保留。
  const explicitSchemaNames =
    includePaths?.length || scopePath !== '/'
      ? explicitlySelectedSchemas.map((item) => item.schema.name)
      : []

  const availableSchemaNames = new Set(plan.schemas.map((item) => item.schema.name))
  const closureNames = collectReferencedSchemaNames(
    selectedOperations.map((item) => ({
      parameters: item.operation.commonParameters,
      operation: item.operation.operation
    })),
    availableSchemaNames,
    (name) => plan.schemaMap.get(name)?.schema.schema,
    explicitSchemaNames
  )

  // 未指定白名单/scope、仅使用 excludePathPattern 时，保留未被排除且未被删除的模型，以及所有被存活接口引用的模型。
  const selectedSchemas = plan.schemas.filter((schema) => {
    if (closureNames.has(schema.schema.name)) return true
    if (!includePaths?.length && scopePath === '/') {
      const logicalUrl = toEncodedLogicalUrl(baseUrl, schema.logicalPath)
      return !isExcluded || (!isExcluded(schema.url) && !isExcluded(logicalUrl))
    }
    return false
  })

  const overviewExplicitlySelected =
    Boolean(includePaths?.length) &&
    isPathIncluded(plan.overviewLogicalPath, includePaths) &&
    (!isExcluded ||
      (!isExcluded(plan.overviewUrl) &&
        !isExcluded(toEncodedLogicalUrl(baseUrl, plan.overviewLogicalPath))))

  const hasContent = selectedOperations.length > 0 || explicitlySelectedSchemas.length > 0
  const overviewIncluded = hasContent || overviewExplicitlySelected

  return {
    overviewIncluded,
    operations: selectedOperations,
    schemas: selectedSchemas
  }
}

/** 将 Knife4j/Swagger/Loci hash 深链映射到候选清单中的真实逻辑路径。 */
export function resolveOpenApiHashMatchedPaths(
  inputUrl: string,
  candidates: readonly SourceCandidateItem[]
): string[] {
  const hint = parseOpenApiUrlHint(inputUrl)
  if (!hint) return []
  if (hint.path) {
    const exact = candidates.find((item) => item.path === hint.path)
    if (exact) return [exact.path]
  }
  const ops = candidates.filter((item) => item.kind === 'operation')
  const matchGroup = (item: SourceCandidateItem, group?: string): boolean =>
    !group || !item.group || item.group.toLowerCase() === group.toLowerCase()

  if (hint.tag && hint.operationId) {
    const exact = ops.filter(
      (item) =>
        matchGroup(item, hint.group) &&
        item.tag === hint.tag &&
        item.operationId === hint.operationId
    )
    if (exact.length) return exact.map((item) => item.path)
    const byTagAndOp = ops.filter(
      (item) => item.tag === hint.tag && item.operationId === hint.operationId
    )
    if (byTagAndOp.length) return byTagAndOp.map((item) => item.path)
  }
  if (hint.tag) {
    const byGroupAndTag = ops.filter(
      (item) => matchGroup(item, hint.group) && item.tag === hint.tag
    )
    if (byGroupAndTag.length) return byGroupAndTag.map((item) => item.path)
    const byTag = ops.filter((item) => item.tag === hint.tag)
    if (byTag.length) return byTag.map((item) => item.path)
  }
  const opCandidate = hint.operationId ?? hint.segments.at(-1)
  if (opCandidate) {
    const byOp = ops.filter((item) => item.operationId === opCandidate)
    if (byOp.length) return byOp.map((item) => item.path)
  }
  return []
}

/** 读取 OpenAPI 文档顶层 `tags` 的描述映射。 */
export function readOpenApiTagDescriptions(document: OpenApiDocument): Map<string, string> {
  const map = new Map<string, string>()
  const rawTags = document.tags
  if (!Array.isArray(rawTags)) return map
  for (const item of rawTags) {
    const record = objectValue(item)
    const name = stringValue(record?.name)
    const description = stringValue(record?.description)
    if (name && description) map.set(name, description)
  }
  return map
}

export function listOpenApiRawOperationsAndSchemas(document: OpenApiDocument): {
  operations: OpenApiOperation[]
  schemas: OpenApiSchema[]
} {
  return {
    operations: listOpenApiOperations(document),
    schemas: listOpenApiSchemas(document)
  }
}

function toEncodedLogicalUrl(baseUrl: string, logicalPath: string): string {
  const encoded = logicalPath
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  return new URL(`/${encoded}`, baseUrl).toString()
}
