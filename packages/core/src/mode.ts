import type { ParsedPage } from './crawl.js'

export type SelectedFetchMode = 'http' | 'browser'

const UNICODE_TOKEN_PATTERN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[\p{L}\p{N}_]+/gu

const PLACEHOLDER_ONLY_PATTERN =
  /^(?:loading|loading\.{1,3}|加载中|正在加载|请稍候|please wait|just a moment|checking your browser|initializing|redirecting)[.!…\s]*$/iu

const JS_SHELL_TEXT_PATTERN =
  /(?:you need to enable javascript|please enable javascript|requires javascript|javascript is required|javascript must be enabled|请启用\s*javascript|需要启用\s*javascript|请开启\s*javascript)/iu

const SUBSTANTIVE_HEADING_PATTERN = /^#{1,3}\s+\S/mu

/**
 * 判断 HTTP 抓取到的首页面是否已包含实质技术正文，而非空白 SPA 壳页或加载占位；
 * 若已充分渲染，auto 模式将直接采用 HTTP 而无需启动无头浏览器。
 */
export function isSubstantiveHttpPage(page: ParsedPage): boolean {
  const plainText = stripMarkdownSyntax(page.markdown)
  if (!plainText) return false
  if (plainText.length <= 200 && PLACEHOLDER_ONLY_PATTERN.test(plainText)) return false
  if (plainText.length <= 240 && JS_SHELL_TEXT_PATTERN.test(plainText)) return false

  const hints = page.renderHints
  const codeFenceCount = countCodeBlocks(page.markdown)
  if (hints) {
    if (!hints.hasScripts && !hints.hasSpaRoot && !hints.hasJsRequiredNoscript) {
      return true
    }
    if (hints.hasSpaRoot && (hints.spaRootTextLength ?? 0) < 80 && plainText.length < 160) {
      return false
    }
    if (hints.hasJsRequiredNoscript && plainText.length < 200 && codeFenceCount === 0) {
      return false
    }
    if (hints.hasScripts) {
      return (
        plainText.length >= 160 ||
        codeFenceCount >= 2 ||
        (SUBSTANTIVE_HEADING_PATTERN.test(page.markdown) && plainText.length >= 80)
      )
    }
  }
  return (
    plainText.length >= 120 ||
    codeFenceCount >= 2 ||
    (SUBSTANTIVE_HEADING_PATTERN.test(page.markdown) && plainText.length >= 40)
  )
}

export function selectFetchMode(httpPage: ParsedPage, browserPage: ParsedPage): SelectedFetchMode {
  const httpText = comparableText(httpPage.markdown)
  const browserText = comparableText(browserPage.markdown)
  const similarity = tokenSimilarity(httpText, browserText)
  const browserHasTooMuchContent = browserText.length > httpText.length * 1.1
  const titlesMatch = httpPage.title.trim() === browserPage.title.trim()
  const codeBlocksMatch =
    countCodeBlocks(httpPage.markdown) === countCodeBlocks(browserPage.markdown)
  return similarity >= 0.9 && !browserHasTooMuchContent && titlesMatch && codeBlocksMatch
    ? 'http'
    : 'browser'
}

function stripMarkdownSyntax(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/```[^\n]*\n?/g, ' '))
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~|-]+/g, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
}

function comparableText(markdown: string): string {
  return markdown.replace(/\s+/g, ' ').trim().toLowerCase()
}

function tokenSimilarity(left: string, right: string): number {
  if (left === right) return 1
  if (!left || !right) return 0
  const leftTokens = new Set(left.match(UNICODE_TOKEN_PATTERN) ?? [])
  const rightTokens = new Set(right.match(UNICODE_TOKEN_PATTERN) ?? [])
  const denominator = Math.max(leftTokens.size, rightTokens.size)
  if (!denominator) return 0
  const overlap = [...leftTokens].filter((token) => rightTokens.has(token)).length
  return overlap / denominator
}

function countCodeBlocks(markdown: string): number {
  return (markdown.match(/```/g) ?? []).length
}
