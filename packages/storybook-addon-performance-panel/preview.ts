/**
 * @fileoverview Preview Entry Point for Performance Monitor Addon
 *
 * Registers the universal browser-level performance monitor decorator
 * (frame timing, input latency, layout shifts, long tasks, memory, etc.).
 *
 * This default entry (`.`) is framework-agnostic and has no React dependency.
 * React projects that also want React.Profiler render metrics should use the
 * `./react` subpath, which layers `withReactProfiler` on top of
 * `withPerformanceMonitor`.
 *
 * @see {@link ./preview-react.ts} - React preview (universal + React.Profiler)
 * @module preview
 */
import type {ProjectAnnotations, Renderer} from 'storybook/internal/types'

import {installPreviewReportListener} from './core/preview-core'
import {afterEachPerformanceReport, beforeEachPerformanceReport, withPerformanceMonitor} from './decorators/universal'

const preview: ProjectAnnotations<Renderer> = {
  decorators: [withPerformanceMonitor],
  beforeAll: installPreviewReportListener,
  beforeEach: [beforeEachPerformanceReport],
  afterEach: [afterEachPerformanceReport],
}

export default preview
