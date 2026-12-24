import { parse, type HTMLElement } from 'node-html-parser'
import { htmlToMarkdown } from '@mdream/js'
import { deriveUrlPathTitle } from '@loci/shared'
import type { PageRenderHints, ParsedPage } from './types.js'
import { normalizeUrl } from './url.js'

const SPA_ROOT_SELECTORS = [
  '#root',
  '#app',
  '#__next',
  '#__nuxt',
  '#___gatsby',
  '#svelte',
  'app-root'
].join(', ')

const DOC_CHROME_SELECTORS = [
  '[aria-label="breadcrumb"]',
  '[aria-label="breadcrumbs"]',
  '[aria-label="Breadcrumb"]',
  '[aria-label="Breadcrumbs"]',
  '[aria-label="Docs pages"]',
  '.breadcrumb',
  '.breadcrumbs',
  '.theme-doc-breadcrumbs',
  '.pagination-nav',
  '.prev-next',
  '.VPPageFooter',
  '.VPDocFooter',
  '.vp-doc-footer',
  '.doc-footer',
  '.theme-doc-footer',
  '.theme-edit-this-page',
  '.theme-last-updated',
  '.edit-link',
  '.last-updated',
  '.skip-to-content'
].join(', ')

const JS_REQUIRED_NOSCRIPT_PATTERN =
  /(?:enable|need|require|requires|turn on)\s+javascript|javascript\s+(?:is\s+required|must\s+be\s+enabled)|(?:启用|开启|需要)\s*javascript/iu

const EDIT_LINK_TEXT_PATTERN =
  /^(?:edit\s+this\s+page|edit\s+on\s+github|edit\s+page\s+on\s+github|编辑此页|在\s*github\s*上编辑此页)$/iu

const COPY_ACTION_TEXT_PATTERN =
  /^(?:copy\s+(?:markdown|page|code|as\s+markdown)|复制\s*(?:markdown|页面|代码))$/iu

const TOC_SUMMARY_TEXT_PATTERN =
  /^(?:table\s+of\s+contents|contents|on\s+this\s+page|目录|本页目录)$/iu

const HEADER_ANCHOR_SELECTORS =
  'a.headerlink, a.header-anchor, a.anchor, a.anchorjs-link, a.hash-link'

const TOC_CONTAINER_SELECTORS = [
  '.toc',
  '.table-of-contents',
  '.md-nav--secondary',
  '[aria-label="Table of contents"]',
  '[aria-label="Table Of Contents"]',
  '[aria-label="On this page"]'
].join(', ')

const ANCHOR_SYMBOL_ONLY_PATTERN = /^[\s¶#§\u200B-\u200D\uFEFF]*$/u
const ZERO_WIDTH_PATTERN = /[\u200B-\u200D\uFEFF]/gu

export function isImmediateStaticHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/\.$/u, '')
  return ['.github.io', '.gitlab.io'].some((suffix) => normalized.endsWith(suffix))
}

/** 解析 HTML 正文、语言、图标、渲染线索和同页候选链接，供 HTTP 与浏览器渲染管线复用。 */
export function parsePage(html: string, pageUrl: string): ParsedPage {
  const root = parse(html)
  const hostname = new URL(pageUrl).hostname
  const ogTitle =
    root.querySelector('meta[property="og:title"]')?.getAttribute('content')?.trim() || ''
  const htmlTitle = root.querySelector('title')?.text.trim() || ''
  const mainHeading = root.querySelector('main h1, article h1, h1')?.text.trim() || ''
  const title = htmlTitle || ogTitle || mainHeading || hostname
  const description =
    root.querySelector('meta[name="description"]')?.getAttribute('content')?.trim() ||
    root.querySelector('meta[property="og:description"]')?.getAttribute('content')?.trim() ||
    undefined
  const language = root.querySelector('html')?.getAttribute('lang')?.trim() || 'und'
  const iconHref = root
    .querySelectorAll('link')
    .find((link) => link.getAttribute('rel')?.toLowerCase().split(/\s+/).includes('icon'))
    ?.getAttribute('href')
  const iconUrl =
    (iconHref && resolveLink(iconHref, pageUrl)) ?? new URL('/favicon.ico', pageUrl).toString()
  const renderHints = collectRenderHints(root)
  const linkCandidates = root.querySelectorAll('a').flatMap((link) => {
    const href = link.getAttribute('href')
    const url = href ? resolveLink(href, pageUrl) : undefined
    if (!url) return []
    const label =
      link.getAttribute('aria-label')?.trim() ||
      link.getAttribute('title')?.trim() ||
      link.text.trim()
    return [
      {
        url,
        title: label || deriveUrlPathTitle(url),
        titleSource: label ? ('link_text' as const) : ('pathname' as const)
      }
    ]
  })
  const uniqueCandidates = [
    ...new Map(linkCandidates.map((candidate) => [candidate.url, candidate])).values()
  ]

  root
    .querySelectorAll('script, style, nav, footer, header, aside, noscript')
    .forEach((node) => node.remove())
  const content =
    root.querySelector('main') ??
    root.querySelector('article') ??
    root.querySelector('body') ??
    root
  stripDocChromeNoise(content, pageUrl)
  const markdown = cleanConvertedMarkdown(htmlToMarkdown(content.innerHTML))
  return {
    title: title.replace(ZERO_WIDTH_PATTERN, '').trim() || hostname,
    ...(description ? { description } : {}),
    language,
    markdown,
    links: uniqueCandidates.map((candidate) => candidate.url),
    linkCandidates: uniqueCandidates,
    iconUrl,
    renderHints
  }
}

/** 在移除脚本与 noscript 之前记录页面渲染特征，供 HTTP-first 自动探测识别空 SPA 壳页。 */
function collectRenderHints(root: HTMLElement): PageRenderHints {
  const hasScripts = root.querySelector('script') !== null
  const spaRoot = root.querySelector(SPA_ROOT_SELECTORS)
  const hasJsRequiredNoscript = root
    .querySelectorAll('noscript')
    .some((node) => JS_REQUIRED_NOSCRIPT_PATTERN.test(node.text))
  const spaRootTextLength = spaRoot ? spaRoot.text.replace(/\s+/gu, ' ').trim().length : undefined
  return {
    hasScripts,
    hasSpaRoot: spaRoot !== null,
    hasJsRequiredNoscript,
    ...(spaRootTextLength !== undefined ? { spaRootTextLength } : {})
  }
}

/** 轻量剔除明确无歧义的文档框架噪音、标题锚点、TOC 折叠块与内联 data: 图片载荷，并规范代码块语言。 */
function stripDocChromeNoise(content: HTMLElement, pageUrl: string): void {
  for (const node of content.querySelectorAll(DOC_CHROME_SELECTORS)) {
    if (node === content) continue
    if (node.querySelector('pre, code, h1, h2, main, article')) continue
    node.remove()
  }
  for (const node of content.querySelectorAll(TOC_CONTAINER_SELECTORS)) {
    if (node === content) continue
    if (node.querySelector('pre, code, h1, main, article')) continue
    node.remove()
  }
  for (const details of content.querySelectorAll('details')) {
    if (details.querySelector('pre, code, h1, main, article')) continue
    const summaryText = details.querySelector('summary')?.text.replace(/\s+/gu, ' ').trim() ?? ''
    if (TOC_SUMMARY_TEXT_PATTERN.test(summaryText)) details.remove()
  }
  normalizeCodeBlocks(content)
  stripHeadingAnchors(content, pageUrl)
  for (const button of content.querySelectorAll('button')) {
    const text = button.text.replace(/\s+/gu, ' ').trim()
    const title = button.getAttribute('title')?.trim() ?? ''
    if (
      button.classList.contains('copy') ||
      COPY_ACTION_TEXT_PATTERN.test(text) ||
      COPY_ACTION_TEXT_PATTERN.test(title)
    ) {
      button.remove()
    }
  }
  for (const image of content.querySelectorAll('img')) {
    const srcset = image.getAttribute('srcset')?.trim() ?? ''
    if (/^data:/iu.test(srcset)) image.removeAttribute('srcset')
    const src = image.getAttribute('src')?.trim() ?? ''
    if (!/^data:/iu.test(src)) continue
    const lazySrc = image.getAttribute('data-src')?.trim() ?? ''
    if (lazySrc && !/^data:/iu.test(lazySrc)) {
      image.setAttribute('src', lazySrc)
    } else {
      image.remove()
    }
  }
  for (const source of content.querySelectorAll('source')) {
    const srcset = source.getAttribute('srcset')?.trim() ?? ''
    if (/^data:/iu.test(srcset)) source.remove()
  }
  for (const link of content.querySelectorAll('a')) {
    if (link.querySelector('pre, code, h1, h2, h3, img')) continue
    const href = link.getAttribute('href')?.trim() ?? ''
    if (/^javascript:/iu.test(href)) {
      link.remove()
      continue
    }
    const text = link.text.replace(/\s+/gu, ' ').trim()
    if (EDIT_LINK_TEXT_PATTERN.test(text) || COPY_ACTION_TEXT_PATTERN.test(text)) {
      link.remove()
    }
  }
}

/** 清理 VitePress/Shiki 代码块外飘的语言标签与复制按钮，并将语言写入 pre 属性供 Markdown 转换识别。 */
function normalizeCodeBlocks(content: HTMLElement): void {
  for (const wrapper of content.querySelectorAll('div')) {
    const wrapperClass = wrapper.getAttribute('class') ?? ''
    const classMatch = /\blanguage-([a-z0-9_+-]+)\b/iu.exec(wrapperClass)
    if (!classMatch) continue
    // node-html-parser 将 <pre> 视为原始文本容器，需直接操作 <pre> 节点属性。
    const pre = wrapper.querySelector('pre')
    if (!pre) continue
    const langSpan = wrapper.querySelector('span.lang')
    const lang = langSpan?.text.trim() || classMatch[1]?.trim() || ''
    langSpan?.remove()
    wrapper.querySelectorAll('button.copy').forEach((button) => button.remove())
    if (lang) {
      if (!pre.getAttribute('data-lang')) pre.setAttribute('data-lang', lang)
      if (!/\blanguage-/iu.test(pre.getAttribute('class') ?? '')) {
        const prev = pre.getAttribute('class')?.trim()
        pre.setAttribute('class', prev ? `${prev} language-${lang}` : `language-${lang}`)
      }
    }
  }
}

/** 清理标题内的锚点链接（¶/#/零宽字符），并将包裹标题文字的同页锚点解包为纯文本。 */
function stripHeadingAnchors(content: HTMLElement, pageUrl: string): void {
  for (const anchor of content.querySelectorAll(HEADER_ANCHOR_SELECTORS)) {
    anchor.remove()
  }
  for (const heading of content.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
    for (const link of heading.querySelectorAll('a')) {
      const text = link.text
      const href = link.getAttribute('href')?.trim() ?? ''
      if (ANCHOR_SYMBOL_ONLY_PATTERN.test(text)) {
        link.remove()
        continue
      }
      if (isSamePageAnchorHref(href, pageUrl)) {
        link.replaceWith(link.innerHTML)
      }
    }
  }
}

function isSamePageAnchorHref(href: string, pageUrl: string): boolean {
  if (!href) return false
  if (href.startsWith('#') || href.startsWith('?')) return true
  try {
    const target = new URL(href, pageUrl)
    const base = new URL(pageUrl)
    return (
      target.origin === base.origin && target.pathname === base.pathname && Boolean(target.hash)
    )
  } catch {
    return false
  }
}

function cleanConvertedMarkdown(markdown: string): string {
  return markdown
    .replace(ZERO_WIDTH_PATTERN, '')
    .replace(/\n{3,}/gu, '\n\n')
    .trim()
}

function resolveLink(href: string, baseUrl: string): string | undefined {
  try {
    return normalizeUrl(new URL(href, baseUrl).toString())
  } catch {
    return undefined
  }
}
