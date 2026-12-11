import mdx from '@mdx-js/rollup'
import rehypeShiki from '@shikijs/rehype'
import {tanstackStart} from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'
import rehypeAutolink from 'rehype-autolink-headings'
import rehypeSlug from 'rehype-slug'
import remarkGfm from 'remark-gfm'
import {defineConfig, loadEnv} from 'vite'
import typedCssModules from 'vite-plugin-typed-css-modules'

import {llmsTxtPlugin} from './llms-plugin.ts'

export default defineConfig(({mode}) => {
  const env = loadEnv(mode, '.', '')
  const basePath = env.BASE_PATH ?? '/'

  return {
    base: basePath,
    plugins: [
      llmsTxtPlugin(basePath),
      typedCssModules(),
      mdx({
        remarkPlugins: [remarkGfm],
        rehypePlugins: [
          rehypeSlug,
          [rehypeAutolink, {behavior: 'wrap'}],
          [
            rehypeShiki,
            {
              themes: {
                light: 'github-light',
                dark: 'github-dark',
              },
            },
          ],
        ],
      }),
      tanstackStart({
        srcDirectory: 'app',
        router: {
          routesDirectory: 'routes',
          generatedRouteTree: 'routeTree.gen.ts',
          quoteStyle: 'single',
          semicolons: false,
          routeFileIgnorePattern: '\\.d\\.ts$',
        },
        prerender: {
          enabled: true,
          crawlLinks: true,
          filter: (page: {path: string}) =>
            !page.path.includes('/examples/') &&
            !page.path.includes('#') &&
            !page.path.endsWith('.txt') &&
            !page.path.endsWith('.md'),
        },
      }),
      react({compiler: true}),
    ],
    server: {
      // Listen on all interfaces so portless can proxy to the Vite dev server
      host: true,
    },
    css: {
      transformer: 'lightningcss',
    },
    ssr: {
      noExternal: ['@primer/react'],
    },
    build: {
      cssMinify: 'lightningcss',
    },
  }
})
