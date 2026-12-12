/**
 * @fileoverview Universal Performance Monitor Decorator
 *
 * A framework-agnostic Storybook decorator that enables performance monitoring
 * for any framework (Web Components, HTML, Vue, Svelte, etc.) without requiring
 * React. Uses pure DOM APIs and Storybook's channel for lifecycle management.
 *
 * Unlike the React-specific decorator, this version:
 * - Does NOT wrap the story output (returns it as-is)
 * - Does NOT use React.Profiler (React profiling metrics won't be collected)
 * - Observes Storybook's canvas element (falling back to `#storybook-root`) for DOM counting
 * - Works with any framework renderer
 *
 * For React projects, use the `@github-ui/storybook-addon-performance-panel/react`
 * entry instead, which includes React.Profiler integration for richer
 * React-specific metrics.
 *
 * @module performance-decorator-universal
 * @see {@link ../core/preview-core.ts} - The core lifecycle management
 * @see {@link ./react.tsx} - React-specific decorator with Profiler support
 */

import type {DecoratorFunction, Renderer, StoryContext} from 'storybook/internal/types'

import {formatPerformanceFindings} from '../core/performance-report'
import type {PerformancePanelParameters} from '../core/performance-types'
import {
  ensureReportChannelListener,
  getActiveCore,
  isHeadlessCollectionEnabled,
  PerformanceMonitorCore,
  setActiveCore,
} from '../core/preview-core'

// ============================================================================
// Root Element Discovery
// ============================================================================

/** Maximum time (ms) to wait for #storybook-root to appear in the DOM. */
const ROOT_DISCOVERY_TIMEOUT_MS = 5_000

/** Maximum settle wait (ms) for `afterEachPerformanceReport`. */
const MAX_SETTLE_MS = 5_000

/** Fallback timeout (ms) when waiting for animation frames in throttled/hidden tabs. */
const RAF_SETTLE_FALLBACK_MS = 500

/**
 * Return Storybook's `canvasElement` when it is a usable container, else null.
 * `document.body` is excluded because `play()` may default to it, and observing
 * the whole body would count unrelated DOM.
 */
function getCanvasElement(canvasElement: unknown): HTMLElement | null {
  if (typeof HTMLElement === 'undefined') return null
  if (!(canvasElement instanceof HTMLElement) || canvasElement === document.body) return null
  return canvasElement
}

/**
 * Fallback when no usable `canvasElement` is provided: wait for
 * `#storybook-root` to appear in the DOM, then call `onFound`.
 *
 * Uses a MutationObserver on `document.body` to catch async-mounting
 * frameworks (Vue, Svelte, Web Components) where the root element may
 * not exist by the next animation frame.
 */
function waitForStorybookRoot(core: PerformanceMonitorCore, onFound: (root: HTMLElement) => void): void {
  // Fast path — already in the DOM
  const existing = document.getElementById('storybook-root')
  if (existing) {
    onFound(existing)
    return
  }

  const observer = new MutationObserver(() => {
    // Guard: if a different story started while we were waiting, bail out
    if (getActiveCore() !== core) {
      observer.disconnect()
      return
    }

    const root = document.getElementById('storybook-root')
    if (root) {
      observer.disconnect()
      onFound(root)
    }
  })

  observer.observe(document.body, {childList: true, subtree: true})

  // Safety timeout — don't leak the observer indefinitely
  setTimeout(() => {
    observer.disconnect()
  }, ROOT_DISCOVERY_TIMEOUT_MS)
}

// ============================================================================
// Universal Decorator
// ============================================================================

/**
 * Framework-agnostic Storybook decorator for performance monitoring.
 *
 * Monitors all non-React metrics: frame timing, input latency, layout shifts,
 * long tasks, memory, style mutations, forced-layout LoAF attribution, and more.
 *
 * React render profiling (mount count, update duration, memoization efficiency)
 * is NOT available in this universal version — use the React-specific decorator
 * for that.
 *
 * @example
 * // In .storybook/preview.ts (for non-React frameworks)
 * import type { Preview } from 'storybook'
 * import { withPerformanceMonitor } from '@github-ui/storybook-addon-performance-panel'
 *
 * const preview: Preview = {
 *   decorators: [withPerformanceMonitor],
 * }
 * export default preview
 */
export const withPerformanceMonitor: DecoratorFunction = (storyFn, ctx): Renderer['storyResult'] => {
  const viewMode: string | undefined = ctx.viewMode
  if (viewMode && viewMode !== 'story') {
    ensureReportChannelListener()
    setActiveCore(null)
    return storyFn()
  }

  const params = ctx.parameters.performancePanel as PerformancePanelParameters | undefined
  if (params?.disable) {
    setActiveCore(null)
    ensureReportChannelListener()
    return storyFn()
  }

  // Reuse the existing core if the story hasn't changed.
  // The decorator runs on every render — creating a new core each time
  // would stop/restart metrics collection and lose all accumulated data.
  let core = getActiveCore()
  let isNewCore = false
  if (core?.storyId !== ctx.id) {
    isNewCore = true
    core = new PerformanceMonitorCore(ctx.id)
    setActiveCore(core)
    core.start()
  }

  // Prefer Storybook's canvasElement (set by portable stories / addon-vitest,
  // where there is no #storybook-root). Observing on reuse lets a rerun with
  // a new canvas switch containers.
  const canvas = getCanvasElement(ctx.canvasElement)
  if (canvas) {
    core.observeContainer(canvas)
  } else if (isNewCore) {
    // Fall back to waiting for #storybook-root, using a MutationObserver to
    // handle async-rendering frameworks (Vue, Svelte, Web Components).
    const createdCore = core
    waitForStorybookRoot(createdCore, root => {
      createdCore.observeContainer(root)
    })
  }

  core.setBudgets(params?.budgets)

  if (params?.report === true) {
    core.acquireCollection('report')
  }

  return storyFn()
}

interface StoryReportingLike {
  addReport?: (report: {
    type: string
    version: number
    result: unknown
    status: 'passed' | 'warning' | 'failed'
  }) => void | Promise<void>
}

function waitForAnimationFrames(minFrames: number, isReady: () => boolean): Promise<void> {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    return Promise.resolve()
  }

  return new Promise(resolve => {
    let settled = false
    let remaining = minFrames
    let rafId: number | null = null

    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timeoutId)
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId)
        rafId = null
      }
      resolve()
    }

    const timeoutId = setTimeout(finish, RAF_SETTLE_FALLBACK_MS)

    const step = () => {
      rafId = null
      if (settled) return
      remaining -= 1
      if (remaining <= 0 && isReady()) {
        finish()
      } else {
        rafId = requestAnimationFrame(step)
      }
    }
    rafId = requestAnimationFrame(step)
  })
}

function isTestRunnerContext(): boolean {
  return isHeadlessCollectionEnabled() || '__vitest_worker__' in globalThis || '__vitest_browser_runner__' in globalThis
}

/**
 * Storybook `beforeEach` hook that clears the active core before rerunning
 * the same story in headless/report mode so stale metrics do not leak across
 * distinct test executions.
 *
 * @experimental
 */
export function beforeEachPerformanceReport(context: StoryContext): void {
  const params = context.parameters.performancePanel as PerformancePanelParameters | undefined
  if (params?.disable) return
  if (!isHeadlessCollectionEnabled() && !params?.report) return

  const activeCore = getActiveCore()
  if (activeCore?.storyId === context.id) {
    setActiveCore(null)
  }
}

/**
 * Storybook `afterEach` hook that evaluates the active story's performance
 * metrics and attaches a structured `performance` report via
 * `context.reporting.addReport` when headless reporting or `parameters.performancePanel.report`
 * is active.
 *
 * @experimental
 */
export async function afterEachPerformanceReport(context: StoryContext): Promise<void> {
  const params = context.parameters.performancePanel as PerformancePanelParameters | undefined
  if (params?.disable) return
  if (!isHeadlessCollectionEnabled() && !params?.report) return

  if (getActiveCore()?.storyId !== context.id) return

  const rawSettleMs = typeof params?.settleMs === 'number' && Number.isFinite(params.settleMs) ? params.settleMs : 0
  const settleMs = Math.max(0, Math.min(MAX_SETTLE_MS, rawSettleMs))

  if (typeof requestAnimationFrame === 'function') {
    await waitForAnimationFrames(2, () => {
      const current = getActiveCore()
      return (
        current?.storyId !== context.id ||
        !current.manager.isRunning ||
        current.manager.computeMetrics().observedFrameIntervals > 0
      )
    })
  }
  if (settleMs > 0) {
    await new Promise(resolve => setTimeout(resolve, settleMs))
  }

  const core = getActiveCore()
  if (core?.storyId !== context.id) return

  core.refreshContainerMetrics()
  const report = core.getReport()

  const reporting = context.reporting as StoryReportingLike | undefined
  if (reporting?.addReport) {
    await reporting.addReport({
      type: 'performance',
      version: 2,
      result: report,
      status: report.status === 'insufficient-data' ? 'warning' : report.status,
    })
  }

  if (params?.failOnError && report.status === 'failed' && isTestRunnerContext()) {
    throw new Error(formatPerformanceFindings(report))
  }
}
