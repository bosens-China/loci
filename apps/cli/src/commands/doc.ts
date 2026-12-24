import { readFile } from 'node:fs/promises'
import { Option, type Command } from 'commander'
import type { EditDocumentSectionInput } from '@loci/shared'
import {
  isJsonOutput,
  jsonOption,
  output,
  positive,
  withRuntime,
  type OutputOptions
} from '../command-runtime.js'
import { CliError } from '../errors.js'
import { documentId, documentSummary, library } from '../resources.js'
import { confirmWrite } from '../ui.js'

interface DocOptions extends OutputOptions {
  library?: string
  title?: string
  file?: string
  content?: string
  language?: string
  yes?: boolean
}
function contentOptions(command: Command): Command {
  return jsonOption(command)
    .addOption(new Option('--content <md>', 'Markdown 正文').conflicts('file'))
    .option('--file <file>', '从 UTF-8 文件读取正文')
}
async function content(opts: DocOptions): Promise<string | undefined> {
  return opts.file === undefined ? opts.content : readFile(opts.file, 'utf8')
}

function formatDocumentLine(verb: string, doc: ReturnType<typeof documentSummary>): string {
  return `${verb}\t${doc.id}\t${doc.path}\t${doc.title}`
}

function formatSectionsText(
  sections: readonly { id: string; title: string; level: number; charCount: number }[]
): string {
  if (!sections.length) return '暂无小节'
  return sections.map((s) => `${s.id}\tH${s.level}\t${s.title}\t${s.charCount} 字`).join('\n')
}

/**
 * 确认前只校验目标小节，其余参数规则由 Runtime 统一校验。
 * 携带 --operation-id 时跳过存在性检查，让已提交的同一操作可以由 Runtime 回执重放。
 */
function assertSectionTarget(
  sections: readonly { id: string }[],
  opts: EditDocumentSectionInput & { section?: string }
): void {
  if (opts.action !== 'add' && !opts.section?.trim()) {
    throw new CliError('请通过 --section 指定目标小节 ID', 2)
  }
  if (
    opts.section !== undefined &&
    opts.operationId === undefined &&
    !sections.some((item) => item.id === opts.section)
  ) {
    throw new CliError(
      '小节不存在或与文档不匹配，请先运行 loci doc sections <doc> 查看最新小节 ID',
      2
    )
  }
}

/** 文档内容与小节写入交由运行时完成索引同步、操作去重和锁管理。 */
export function registerEditCommands(program: Command): void {
  const doc = jsonOption(program.command('doc').description('创建、修改文档或编辑 Markdown 小节'))
  contentOptions(doc.command('create <library>').description('创建文档'))
    .requiredOption('--title <title>', '标题')
    .requiredOption('--path <path>', '文档逻辑路径')
    .option('--language <lang>', '语言')
    .action(
      async (ref: string, opts: DocOptions & { title: string; path: string }, command: Command) => {
        const markdown = (await content(opts)) ?? ''
        const record = await withRuntime((r) =>
          r.createDocument(library(r, ref).id, {
            title: opts.title,
            path: opts.path,
            language: opts.language,
            content: markdown
          })
        )
        output(command, documentSummary(record), (d) => formatDocumentLine('已创建文档', d))
      }
    )
  contentOptions(doc.command('update <doc>').description('修改文档（支持文档 ID、短 ID 或路径）'))
    .option('--library <lib>', '限定文档库')
    .option('--title <title>', '标题')
    .option('--language <lang>', '语言')
    .option('--yes', '跳过覆盖正文确认')
    .action(async (ref: string, opts: DocOptions, command: Command) => {
      const markdown = await content(opts)
      const record = await withRuntime(async (r) => {
        const id = documentId(r, ref, opts.library)
        if (markdown !== undefined) {
          await confirmWrite(`覆盖文档「${ref}」的全文？`, opts.yes, isJsonOutput(command))
        }
        return r.updateDocument(id, {
          title: opts.title,
          language: opts.language,
          content: markdown
        })
      })
      output(command, documentSummary(record), (d) => formatDocumentLine('已更新文档', d))
    })
  jsonOption(doc.command('sections <doc>').description('列出文档小节（支持文档 ID、短 ID 或路径）'))
    .option('--library <lib>', '限定文档库')
    .action(async (ref: string, opts: DocOptions, command: Command) => {
      const sections = await withRuntime((r) =>
        r.listDocumentSections(documentId(r, ref, opts.library))
      )
      output(
        command,
        sections.map(({ id, title, level, charCount }) => ({ id, title, level, charCount })),
        formatSectionsText
      )
    })
  contentOptions(
    doc.command('section <doc>').description('增删改文档小节（支持文档 ID、短 ID 或路径）')
  )
    .addOption(
      new Option('--action <action>', '小节操作')
        .choices(['add', 'update', 'delete'])
        .makeOptionMandatory()
    )
    .option('--library <lib>', '限定文档库')
    .option('--section <id>', '目标小节 ID')
    .option('--heading <h>', '小节标题')
    .option('--level <n>', '标题层级', positive)
    .option('--operation-id <id>', '重试同一操作时复用该 ID')
    .option('--yes', '跳过删除或覆盖正文确认')
    .action(
      async (
        ref: string,
        opts: DocOptions & EditDocumentSectionInput & { section?: string },
        command: Command
      ) => {
        const markdown = await content(opts)
        const record = await withRuntime(async (r) => {
          const id = documentId(r, ref, opts.library)
          const sections = r.listDocumentSections(id)
          assertSectionTarget(sections, opts)
          if (opts.action === 'delete' || (opts.action === 'update' && markdown !== undefined)) {
            const action = opts.action === 'delete' ? '删除' : '覆盖'
            await confirmWrite(
              `${action}文档「${ref}」的小节「${opts.section ?? ''}」？`,
              opts.yes,
              isJsonOutput(command)
            )
          }
          return r.editDocumentSection(id, {
            action: opts.action,
            sectionId: opts.section,
            heading: opts.heading,
            level: opts.level,
            content: markdown,
            operationId: opts.operationId
          })
        })
        output(command, documentSummary(record), (d) => formatDocumentLine('已更新小节', d))
      }
    )

  jsonOption(
    program
      .command('delete <libraries...>')
      .description('删除一个或多个文档库，或删除单库内的指定文档及子树')
  )
    .option('--doc <targets...>', '文档 ID 或子树路径（仅支持单个文档库）')
    .option('--yes', '跳过确认')
    .action(
      async (
        refs: string[],
        opts: OutputOptions & { doc?: string[]; yes?: boolean },
        command: Command
      ) => {
        const json = isJsonOutput(command)
        if (opts.doc && refs.length > 1) {
          throw new CliError('--doc 仅支持指定单个文档库', 2)
        }
        if (opts.doc) {
          const { source, result } = await withRuntime(async (r) => {
            const target = library(r, refs[0]!)
            await confirmWrite(`从 ${target.name} 删除 ${opts.doc!.join('、')}？`, opts.yes, json)
            return {
              source: target,
              result: { libraryId: target.id, ...r.deleteDocuments(target.id, opts.doc!) }
            }
          })
          output(command, result, (res) => `已从 ${source.name} 删除 ${res.deleted} 篇文档`)
          return
        }

        const deleted = await withRuntime(async (r) => {
          const unique = new Map(
            refs.map((ref) => {
              const source = library(r, ref)
              return [source.id, source] as const
            })
          )
          const sources = [...unique.values()]
          await confirmWrite(
            `删除整个文档库 ${sources.map((s) => s.name).join('、')}？`,
            opts.yes,
            json
          )
          for (const source of sources) r.deleteLibrary(source.id)
          return sources
        })

        const payload =
          deleted.length === 1
            ? { libraryId: deleted[0]!.id, deleted: true }
            : deleted.map((source) => ({ libraryId: source.id, deleted: true }))
        output(command, payload, () =>
          deleted.map((source) => `已删除文档库 ${source.name}（${source.id}）`).join('\n')
        )
      }
    )
}
