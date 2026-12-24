/** 只读来源探测与两级发现的传输契约，供抓取器、CLI 与本机 Web 共用。 */
export type SourceInspectionDiscovery =
  'github' | 'llms' | 'openapi' | 'sitemap' | 'pages' | 'unknown'
export type SourceEstimateKind = 'exact' | 'lower_bound' | 'unknown'

export interface SourcePathGroup {
  path: string
  pages: number
}

/** 从输入 URL（尤其是 Knife4j/Swagger hash 深链）解析出的定位线索。 */
export interface SourceInspectUrlHint {
  rawHash?: string
  group?: string
  tag?: string
  operationId?: string
  path?: string
  segments: string[]
  matchedPaths: string[]
}

export interface SourceOpenApiGroup {
  name: string
  url: string
  title?: string
  version?: string
  description?: string
  operationCount: number
  schemaCount: number
}

export interface SourceOpenApiTag {
  name: string
  description?: string
  group?: string
  count: number
  path: string
}

export interface SourceOpenApiSummary {
  groups: SourceOpenApiGroup[]
  tags: SourceOpenApiTag[]
  operationCount: number
  schemaCount: number
}

export type SourceCandidateItemKind = 'page' | 'overview' | 'operation' | 'schema'

export interface SourceCandidateItem {
  path: string
  title: string
  url: string
  kind: SourceCandidateItemKind
  group?: string
  tag?: string
  method?: string
  apiPath?: string
  operationId?: string
  description?: string
}

export interface SourceInspectionItemsPage {
  total: number
  offset: number
  limit: number
  truncated: boolean
  items: SourceCandidateItem[]
}

export interface SourceInspection {
  url: string
  kind: 'web' | 'github'
  scopePath: string
  discovery: SourceInspectionDiscovery
  estimateKind: SourceEstimateKind
  estimatedPages: number | null
  excludedPages: number
  pathGroups: SourcePathGroup[]
  githubDefaultBranch?: string
  githubRevision?: string
  title?: string
  description?: string
  version?: string
  urlHint?: SourceInspectUrlHint
  openApi?: SourceOpenApiSummary
  itemsPage?: SourceInspectionItemsPage
}
