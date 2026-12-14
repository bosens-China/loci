import { DOCUMENT_SOURCE_LIMITS } from './source-policy.js'

const MAX_COMPILED_CACHE_SIZE = 128
const MAX_PATHNAME_LENGTH = 4096
const compiledPatternCache = new Map<string, RegExp>()

/** 规范化用户填写的路径排除正则；空字符串表示不启用。 */
export function normalizeExcludePathPattern(input?: string | null): string | null {
  const pattern = input?.trim() ?? ''
  if (!pattern) return null
  if (pattern.length > DOCUMENT_SOURCE_LIMITS.excludePathPatternLength.max) {
    throw new Error(
      `排除路径正则不能超过 ${DOCUMENT_SOURCE_LIMITS.excludePathPatternLength.max} 个字符`
    )
  }
  compileExcludeRegExp(pattern)
  return pattern
}

/** 生成只匹配 URL pathname 的排除函数，并复用预编译正则。 */
export function createPathExclusionMatcher(
  input?: string | null
): ((url: string) => boolean) | undefined {
  const pattern = input?.trim() ?? ''
  if (!pattern) return undefined
  if (pattern.length > DOCUMENT_SOURCE_LIMITS.excludePathPatternLength.max) {
    throw new Error(
      `排除路径正则不能超过 ${DOCUMENT_SOURCE_LIMITS.excludePathPatternLength.max} 个字符`
    )
  }
  const expression = compileExcludeRegExp(pattern)
  return (url) => {
    const pathname = new URL(url).pathname
    if (pathname.length > MAX_PATHNAME_LENGTH) return true
    return expression.test(pathname)
  }
}

export function isPathExcluded(url: string, input?: string | null): boolean {
  return createPathExclusionMatcher(input)?.(url) ?? false
}

function compileExcludeRegExp(pattern: string): RegExp {
  const cached = compiledPatternCache.get(pattern)
  if (cached) return cached
  if (hasUnsafeBacktrackingPattern(pattern)) {
    throw new Error('排除路径正则包含高风险回溯结构，请简化嵌套量词或反向引用')
  }
  let expression: RegExp
  try {
    expression = new RegExp(pattern, 'u')
  } catch {
    throw new Error('排除路径正则格式无效')
  }
  if (compiledPatternCache.size >= MAX_COMPILED_CACHE_SIZE) {
    const oldest = compiledPatternCache.keys().next().value
    if (oldest !== undefined) compiledPatternCache.delete(oldest)
  }
  compiledPatternCache.set(pattern, expression)
  return expression
}

/** 拦截嵌套重复量词与反向引用，防止指数级正则回溯阻塞事件循环。 */
function hasUnsafeBacktrackingPattern(pattern: string): boolean {
  const groupHasRepeatStack: boolean[] = []
  let inCharClass = false

  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]!
    if (char === '\\') {
      const next = pattern[index + 1]
      if (!inCharClass && next && ((next >= '1' && next <= '9') || next === 'k')) return true
      index += 1
      continue
    }
    if (inCharClass) {
      if (char === ']') inCharClass = false
      continue
    }
    if (char === '[') {
      inCharClass = true
      continue
    }
    if (char === '(') {
      groupHasRepeatStack.push(false)
      continue
    }
    if (char === ')') {
      const innerRepeated = groupHasRepeatStack.pop() ?? false
      const quantifier = readRepeatingQuantifier(pattern, index + 1)
      if (innerRepeated && quantifier.repeating) return true
      if ((innerRepeated || quantifier.repeating) && groupHasRepeatStack.length > 0) {
        groupHasRepeatStack[groupHasRepeatStack.length - 1] = true
      }
      index += quantifier.consumed
      continue
    }
    const quantifier = readRepeatingQuantifier(pattern, index)
    if (quantifier.consumed > 0) {
      if (quantifier.repeating && groupHasRepeatStack.length > 0) {
        groupHasRepeatStack[groupHasRepeatStack.length - 1] = true
      }
      index += quantifier.consumed - 1
    }
  }
  return false
}

function readRepeatingQuantifier(
  pattern: string,
  start: number
): { repeating: boolean; consumed: number } {
  const char = pattern[start]
  if (char === '*' || char === '+') {
    const lazy = pattern[start + 1] === '?' ? 1 : 0
    return { repeating: true, consumed: 1 + lazy }
  }
  if (char === '?') {
    const lazy = pattern[start + 1] === '?' ? 1 : 0
    return { repeating: false, consumed: 1 + lazy }
  }
  if (char === '{') {
    const match = /^\{(\d+)(?:,(\d*))?\}\??/u.exec(pattern.slice(start))
    if (match) {
      const min = Number(match[1])
      const hasComma = match[0].includes(',')
      const max = match[2] ? Number(match[2]) : hasComma ? Number.POSITIVE_INFINITY : min
      return { repeating: max > 1, consumed: match[0].length }
    }
  }
  return { repeating: false, consumed: 0 }
}
