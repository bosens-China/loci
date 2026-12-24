import { safeDecodeUriComponent } from '@loci/shared'

/** 递归收集给定 OpenAPI JSON 子树（以及可选初始模型名）中所有引用的 schema 名称（支持环引用）。 */
export function collectReferencedSchemaNames(
  rootValues: readonly unknown[],
  availableSchemaNames: ReadonlySet<string>,
  schemaLookup: (name: string) => unknown,
  initialNames: readonly string[] = []
): Set<string> {
  const visited = new Set<string>()
  const queue: string[] = []

  const enqueueName = (name: string): void => {
    if (!availableSchemaNames.has(name) || visited.has(name)) return
    visited.add(name)
    queue.push(name)
  }

  for (const name of initialNames) enqueueName(name)
  for (const value of rootValues) {
    for (const refName of extractSchemaRefsFromValue(value)) enqueueName(refName)
  }

  let cursor = 0
  while (cursor < queue.length) {
    const current = queue[cursor]!
    cursor += 1
    const schema = schemaLookup(current)
    for (const refName of extractSchemaRefsFromValue(schema)) enqueueName(refName)
  }
  return visited
}

function extractSchemaRefsFromValue(root: unknown): string[] {
  const refs: string[] = []
  const stack: unknown[] = [root]
  const seenObjects = new Set<object>()

  while (stack.length > 0) {
    const current = stack.pop()
    if (!current || typeof current !== 'object') continue
    if (seenObjects.has(current)) continue
    seenObjects.add(current)

    if (Array.isArray(current)) {
      for (const item of current) stack.push(item)
      continue
    }

    const record = current as Record<string, unknown>
    if (typeof record.$ref === 'string') {
      const name = parseLocalSchemaRefName(record.$ref)
      if (name) refs.push(name)
    }
    for (const value of Object.values(record)) {
      if (value && typeof value === 'object') stack.push(value)
    }
  }
  return refs
}

/** 解析 `#/components/schemas/Foo` 与 `#/definitions/Foo`（含 JSON Pointer 转义与 URI 解码）。 */
export function parseLocalSchemaRefName(ref: string): string | undefined {
  const trimmed = ref.trim()
  const prefixes = ['#/components/schemas/', '#/definitions/']
  for (const prefix of prefixes) {
    if (!trimmed.startsWith(prefix)) continue
    const raw = trimmed.slice(prefix.length).split('/')[0]
    if (!raw) return undefined
    const decoded = safeDecodeUriComponent(raw).replace(/~1/gu, '/').replace(/~0/gu, '~')
    return decoded || undefined
  }
  return undefined
}
