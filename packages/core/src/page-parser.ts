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

export function isImmediateStaticHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/\.$/u, '')
  return ['.github.io', '.gitlab.io'].some((suffix) => normalized.endsWith(suffix))
}

/** 解析 HTML 正文、语言、图标、渲染线索和同页候选链接，供 HTTP 与浏览器渲染管线复用。 */
export function parsePage(html: string, pageUrl: string): ParsedPage {
  const root = parse(html)
  const title = root.querySelector('title')?.text.trim() || new URL(pageUrl).hostname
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
  stripDocChromeNoise(content)
  return {
    title,
    language,
    markdown: htmlToMarkdown(content.innerHTML).trim(),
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

/** 轻量剔除明确无歧义的文档框架噪音与内联 data: 图片载荷，保护正文标题与代码块不被误删。 */
function stripDocChromeNoise(content: HTMLElement): void {
  for (const node of content.querySelectorAll(DOC_CHROME_SELECTORS)) {
    if (node === content) continue
    if (node.querySelector('pre, code, h1, h2, main, article')) continue
    node.remove()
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
    const text = link.text.replace(/\s+/gu, ' ').trim()
    if (EDIT_LINK_TEXT_PATTERN.test(text)) link.remove()
  }
}

function resolveLink(href: string, baseUrl: string): string | undefined {
  try {
    return normalizeUrl(new URL(href, baseUrl).toString())
  } catch {
    return undefined
  }
}
