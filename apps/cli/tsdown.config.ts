import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: 'src/index.ts',
  format: 'esm',
  platform: 'node',
  target: 'node22',
  outDir: 'dist',
  outExtensions: () => ({ js: '.js' }),
  copy: [
    {
      from: '../../.agents/skills/use-loci',
      to: 'dist/resources/skills'
    },
    {
      from: '../web/dist',
      to: 'dist/resources/ui'
    }
  ],
  clean: true,
  sourcemap: true,
  deps: {
    // 私有 workspace 包与非 CLI 直接声明或需锁定同一 AST 生态的依赖一并打入产物，避免版本错位。
    alwaysBundle: [
      /^@loci\/(?:core|runtime|shared)(?:\/.*)?$/,
      /^drizzle-orm(?:\/.*)?$/,
      'mdast-util-from-markdown',
      'mdast-util-frontmatter',
      'mdast-util-to-markdown',
      'micromark-extension-frontmatter',
      'semver',
      'smol-toml',
      'yauzl',
      'yazl'
    ],
    onlyBundle: [
      'buffer-crc32',
      'character-entities',
      'decode-named-character-reference',
      'devlop',
      'drizzle-orm',
      'escape-string-regexp',
      'fault',
      'format',
      'longest-streak',
      'mdast-util-from-markdown',
      'mdast-util-frontmatter',
      'mdast-util-phrasing',
      'mdast-util-to-markdown',
      'mdast-util-to-string',
      'micromark',
      'micromark-core-commonmark',
      'micromark-extension-frontmatter',
      /^micromark-(?:factory|util)-/,
      'pend',
      'semver',
      'smol-toml',
      /^unist-util-/,
      'yauzl',
      'yazl',
      'zwitch'
    ],
    // 构建期阻止新的 @loci/* 外部引用混入发布产物。
    onlyImport: [/^(?!@loci\/)/]
  }
})
