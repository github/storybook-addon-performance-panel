import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {dirname, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

import type {Plugin} from 'vite'

interface DocEntry {
  slug: string
  file: string
  title: string
  description: string
}

const DOCS: readonly DocEntry[] = [
  {
    slug: 'introduction',
    file: 'introduction.mdx',
    title: 'Introduction',
    description: 'Overview, features, framework support, architecture, and quick start.',
  },
  {
    slug: 'setup',
    file: 'setup.mdx',
    title: 'Getting started',
    description:
      'Installation for non-React and React projects, headless CI, Vitest reporting, MCP collection, and migrating from v1.',
  },
  {
    slug: 'metrics',
    file: 'metrics.mdx',
    title: 'Metrics reference',
    description: 'All collected metrics, thresholds, provenance, and interpretation.',
  },
  {
    slug: 'collectors',
    file: 'collectors.mdx',
    title: 'Collectors reference',
    description: 'How each browser and React collector works, APIs used, and browser support.',
  },
  {
    slug: 'troubleshooting',
    file: 'troubleshooting.mdx',
    title: 'Troubleshooting',
    description: 'Common performance patterns, debugging workflows, and metric correlations.',
  },
]

const FENCE_RE = /^\s*```/
const IMPORT_RE = /^\s*import\s+.*from\s+['"].*['"]\s*;?\s*$/
const DIV_WRAPPER_RE = /^\s*<\/?div(?:\s[^>]*)?>\s*$/
const IMG_TAG_RE = /^\s*<img\b[^>]*\/?>\s*$/

export function mdxToMarkdown(source: string): string {
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  const output: string[] = []
  let inFence = false
  let blankRun = 0

  for (const line of lines) {
    if (FENCE_RE.test(line)) {
      inFence = !inFence
      blankRun = 0
      output.push(line)
      continue
    }

    if (inFence) {
      output.push(line)
      continue
    }

    if (IMPORT_RE.test(line) || DIV_WRAPPER_RE.test(line) || IMG_TAG_RE.test(line)) {
      continue
    }

    const trimmed = line.trimEnd()
    if (trimmed === '') {
      if (output.length === 0) continue
      blankRun += 1
      if (blankRun <= 1) {
        output.push('')
      }
      continue
    }

    blankRun = 0
    output.push(trimmed)
  }

  while (output.length > 0 && output.at(-1) === '') {
    output.pop()
  }

  return `${output.join('\n')}\n`
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Rewrites site-relative docs links (`docs/setup`, `/docs/setup#x`, `${prefix}docs/setup`) to the
 * emitted Markdown URL so they resolve from `docs/*.md` and from llms-full.txt.
 */
export function rewriteDocLinks(markdown: string, prefix: string, slugs: readonly string[]): string {
  const linkRe = new RegExp(`\\]\\((?:${escapeRegExp(prefix)}|/)?docs/([a-z0-9-]+)(#[^)\\s]*)?\\)`, 'g')
  const known = new Set(slugs)
  let inFence = false

  return markdown
    .split('\n')
    .map(line => {
      if (FENCE_RE.test(line)) {
        inFence = !inFence
        return line
      }
      if (inFence) return line
      return line.replace(linkRe, (match, slug: string, hash: string | undefined) =>
        known.has(slug) ? `](${prefix}docs/${slug}.md${hash ?? ''})` : match,
      )
    })
    .join('\n')
}

interface LlmsBundle {
  llmsTxt: string
  llmsFullTxt: string
  docs: Map<string, string>
}

function buildLlmsBundle(contentDir: string, prefix: string): LlmsBundle {
  const docs = new Map<string, string>()
  const sections: string[] = []

  for (const doc of DOCS) {
    const raw = readFileSync(resolve(contentDir, doc.file), 'utf8')
    const markdown = rewriteDocLinks(
      mdxToMarkdown(raw),
      prefix,
      DOCS.map(entry => entry.slug),
    )
    docs.set(doc.slug, markdown)
    sections.push(markdown.trim())
  }

  const docList = DOCS.map(doc => `- [${doc.title}](${prefix}docs/${doc.slug}.md): ${doc.description}`).join('\n')

  const llmsTxt = [
    '# Storybook Addon Performance Panel',
    '',
    '> Real-time performance monitoring panel, headless CI budgets, and agent/MCP reporting for Storybook 11+.',
    '',
    `Full single-file documentation: [llms-full.txt](${prefix}llms-full.txt)`,
    '',
    '## Docs',
    '',
    docList,
    '',
  ].join('\n')

  const llmsFullTxt = `# Storybook Addon Performance Panel\n\n${sections.join('\n\n---\n\n')}\n`

  return {llmsTxt, llmsFullTxt, docs}
}

export function llmsTxtPlugin(basePath: string): Plugin {
  const rootDir = dirname(fileURLToPath(import.meta.url))
  const contentDir = resolve(rootDir, 'app/content')
  const prefix = basePath.endsWith('/') ? basePath : `${basePath}/`

  return {
    name: 'llms-txt-generator',

    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = (req.url ?? '').split('?')[0] ?? ''
        const normalized =
          prefix !== '/' && pathname.startsWith(prefix) ? `/${pathname.slice(prefix.length)}` : pathname

        if (normalized === '/llms.txt') {
          const {llmsTxt} = buildLlmsBundle(contentDir, prefix)
          res.setHeader('Content-Type', 'text/plain; charset=utf-8')
          res.end(llmsTxt)
          return
        }

        if (normalized === '/llms-full.txt') {
          const {llmsFullTxt} = buildLlmsBundle(contentDir, prefix)
          res.setHeader('Content-Type', 'text/plain; charset=utf-8')
          res.end(llmsFullTxt)
          return
        }

        const match = /^\/docs\/([a-z0-9-]+)\.md$/.exec(normalized)
        const slug = match?.[1]
        if (slug) {
          const {docs} = buildLlmsBundle(contentDir, prefix)
          const content = docs.get(slug)
          if (content !== undefined) {
            res.setHeader('Content-Type', 'text/markdown; charset=utf-8')
            res.end(content)
            return
          }
        }

        next()
      })
    },

    closeBundle() {
      const clientDir = resolve(rootDir, 'dist/client')
      if (!existsSync(clientDir)) return

      const {llmsTxt, llmsFullTxt, docs} = buildLlmsBundle(contentDir, prefix)
      writeFileSync(resolve(clientDir, 'llms.txt'), llmsTxt, 'utf8')
      writeFileSync(resolve(clientDir, 'llms-full.txt'), llmsFullTxt, 'utf8')

      const docsDir = resolve(clientDir, 'docs')
      mkdirSync(docsDir, {recursive: true})
      for (const [slug, content] of docs) {
        writeFileSync(resolve(docsDir, `${slug}.md`), content, 'utf8')
      }
    },
  }
}
