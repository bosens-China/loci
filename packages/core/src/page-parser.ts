import { parse } from 'node-html-parser'
import { htmlToMarkdown } from 'mdream'
import { deriveUrlPathTitle } from '@loci/shared'
import type { ParsedPage } from './types.js'
import { normalizeUrl } from './url.js'

export function isImmediateStaticHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/\.$/u, '')
  return ['.github.io', '.gitlab.io'].some((suffix) => normalized.endsWith(suffix))
}

/** 解析 HTML 正文、语言、图标和同页候选链接，供 HTTP 与浏览器渲染管线复用。 */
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
  return {
    title,
    language,
    markdown: htmlToMarkdown(content.innerHTML).trim(),
    links: uniqueCandidates.map((candidate) => candidate.url),
    linkCandidates: uniqueCandidates,
    iconUrl
  }
}

function resolveLink(href: string, baseUrl: string): string | undefined {
  try {
    return normalizeUrl(new URL(href, baseUrl).toString())
  } catch {
    return undefined
  }
}
