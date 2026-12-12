/**
 * @fileoverview React Preview Entry Point for Performance Monitor Addon
 *
 * Auto-loaded by Storybook when the addon is referenced via `./react`:
 *
 * ```ts
 * addons: ['@github-ui/storybook-addon-performance-panel/react']
 * ```
 *
 * Assembles the decorator stack:
 * 1. Universal decorator — browser-level metrics (frame timing, CLS, etc.)
 * 2. React.Profiler decorator — React render profiling (mount count, update duration, etc.)
 *
 * @see {@link ./preview.ts} - Default universal-only preview
 * @module preview-react
 */
import type {ProjectAnnotations, Renderer} from 'storybook/internal/types'

import {installPreviewReportListener} from './core/preview-core'
import {withReactProfiler} from './decorators/react'
import {afterEachPerformanceReport, beforeEachPerformanceReport, withPerformanceMonitor} from './decorators/universal'

const preview: ProjectAnnotations<Renderer> = {
  decorators: [withPerformanceMonitor, withReactProfiler],
  beforeAll: installPreviewReportListener,
  beforeEach: [beforeEachPerformanceReport],
  afterEach: [afterEachPerformanceReport],
}

export default preview
