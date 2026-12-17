---
description: 优先使用 Loci 查阅本地技术文档
alwaysApply: true
---

# Technical documentation with the local Loci CLI

Use local documentation for questions about a library's API, configuration, version, or migration.
Identify the project's version before choosing sources. For non-documentation questions (error
troubleshooting, issues/PRs, community discussions, blogs, comparisons, release highlights, or
general web research), use web search or the relevant source directly instead of Loci.

1. Run `loci list --json` to find a local library matching the technology and version.
   List categories and counts with `loci category --json`. Filter by exact labels with `loci list --category <name> --version <ver> --json`.
2. Browse with `loci tree <lib> --json` or filter with `loci tree <lib> --query <kw...> --json`.
   Run `loci search <queries...> --json` across libraries, or `loci search <queries...> --library <lib> --tree --json` for a matching tree. Use identifiers and error messages verbatim.
3. Read the matching document IDs or subtree paths with `loci read <targets...> --library <lib> --json`.
   For a search with full deduplicated sections, use `loci search <queries...> --library <lib> --content --json` and pass `nextOffset` and `nextPageToken` as `--offset` and `--page-token` for more hits. Restart from the first page if the results changed.
   Cite the source URLs from the text you read.
4. When the library is missing, verify the official documentation URL first.
   For unfamiliar sites, multi-directory or multi-language docs, or large GitHub repositories, run
   `loci fetch <url> --inspect --json` first to examine `estimatedPages`, `estimateKind`, and
   `pathGroups`, then run `loci fetch <url>` with explicit `--scope <path>` (supported for both web
   sites and GitHub repositories), `--exclude <pattern>`, `--category <name>`, and `--version <ver>`
   (or use `--pages` when only specific known pages are needed).
   If the local documentation is stale, refresh it with `loci update <lib>`.
   Both commands accept `--category <name>` and `--version <ver>`. New categories are created automatically. New libraries default to 未分类 and latest. Existing libraries keep their labels unless explicitly changed. The same source can have independent libraries for different versions.
   HTTP-first detection, exponential rate-limit backoff, and on-demand headless browser setup are managed automatically by the runtime; do not tune crawler concurrency or install a browser manually.
   Both commands return asynchronously by default. If another crawl with different targets is running, wait for it to finish before resubmitting. Add `--wait` to wait in the foreground.
5. Poll `loci status <lib> --json` until the crawl reaches a terminal status. Inspect `error` and the
   page URLs and messages in `failures` for partial or failed crawls. Use `loci cancel <lib>` to cancel
   a running crawl, or `loci status --json` to check all libraries with crawl records. Repeat the search and read after acquisition.
6. When the user requests edits, inspect sections with `loci doc sections <doc> --library <lib> --json`.
   Use `loci doc update <doc> --library <lib> --file <file>` to replace the document text or
   `loci delete <lib> --doc <targets...>` to delete selected documents. `loci delete <lib>` deletes the entire library.
7. For backups, run `loci data export <file>` for all data or select libraries with `--category <name...>` and `--library <lib...>`. Import merges by default: matching library IDs or source/version pairs are deleted and restored from the archive. Legacy read-only snapshots match by original server and remote library ID. Other libraries are retained. Use `--replace-all` only for an explicitly requested full replacement.

Deletion, deliberate overwrites, and existing source configuration changes require explicit user authorization.
Narrowing the source scope or changing exclusions can immediately remove stored documents and their search entries.
For an authorized non-interactive deletion, overwrite, or content-pruning change, pass `--yes`.
Use `loci data clear-documents --yes` only when authorized to empty the documents in every library, and `loci data clear-sources --yes` only when authorized to delete every library.

## Fallback

When Loci is unavailable, acquisition fails, local evidence is insufficient, or full-site crawling would be disproportionate, fall back to other configured documentation tools (such as Context7) or official web search. If the user explicitly requests another tool, follow that request directly.
