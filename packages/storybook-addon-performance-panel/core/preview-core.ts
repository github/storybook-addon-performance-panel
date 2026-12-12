/**
 * @fileoverview Framework-Agnostic Performance Monitoring Core
 *
 * Framework-agnostic lifecycle management core for performance monitoring
 * across any Storybook framework (React, Web Components, HTML, Vue, etc.)
 * without a React dependency.
 *
 * The core class manages:
 * - CollectorManager creation and lifecycle (start/stop/reset)
 * - Channel event handling (REQUEST_METRICS, RESET, INSPECT_ELEMENT)
 * - Periodic metrics emission to the panel
 * - Sparkline data sampling
 * - Container DOM observation for element counting
 *
 * @module preview-core
 * @see {@link ../decorators/react.tsx} - React-specific decorator (uses this core)
 * @see {@link ../decorators/universal.ts} - Universal decorator (uses this core)
 */

import {addons} from 'storybook/preview-api'

import {CollectorManager} from '../collectors/collector-manager'
import type {OverheadTelemetry} from './overhead-telemetry'
import {
  evaluatePerformanceReport,
  type PerformanceReport,
  type PerformanceReportSummary,
  summarizePerformanceReport,
} from './performance-report'
import {
  PERF_EVENTS,
  type PerformanceBudgets,
  type PerformanceMetrics,
  type PerformancePanelParameters,
  type ReactMetrics,
} from './performance-types'

// ============================================================================
// Timing Constants
// ============================================================================

/** How often to emit metrics while the panel is visible (ms) */
const UPDATE_INTERVAL_MS = 250

/** How often to sample sparkline data points (ms) */
const SPARKLINE_SAMPLE_INTERVAL_MS = 200

/** Maximum on-demand collection window for channel report requests (ms) */
const MAX_REPORT_COLLECT_MS = 5_000

/** Maximum time (ms) to wait for #storybook-root to appear once collection starts. */
const ROOT_DISCOVERY_TIMEOUT_MS = 5_000

// ============================================================================
// Public Types
// ============================================================================

/** Independent lease holders that keep browser collectors running. */
export type CollectionConsumer = 'panel' | 'headless' | 'report' | 'channel'

/**
 * Raw metrics and profiler snapshot for the active story.
 *
 * @experimental
 */
export interface StoryMetricsSnapshot {
  storyId: string
  metrics: PerformanceMetrics
  profilers: Record<string, ReactMetrics>
}

/**
 * Browser bridge exposed on `globalThis.__STORYBOOK_PERFORMANCE__`.
 *
 * @experimental
 */
export interface StorybookPerformanceBridge {
  getMetrics: () => StoryMetricsSnapshot | null
  getReport: (options?: {budgets?: PerformanceBudgets}) => PerformanceReport | null
  getSummaryReport: (options?: {budgets?: PerformanceBudgets}) => PerformanceReportSummary | null
  enableHeadlessCollection: () => void
  disableHeadlessCollection: () => void
}

export interface ReportRequestPayload {
  requestId?: string
  collectMs?: number
  reset?: boolean
  storyId?: string
}

declare global {
  var __STORYBOOK_PERFORMANCE__: StorybookPerformanceBridge | undefined
}

// ============================================================================
// Cross-Bundle Shared Preview State
// ============================================================================

const SHARED_STATE_SYMBOL = Symbol.for('@github-ui/storybook-addon-performance-panel/preview-core')

interface SharedPreviewState {
  activeCore: PerformanceMonitorCore | null
  headlessCollection: boolean
  reportChannelCleanup: (() => void) | null
}

function getSharedState(): SharedPreviewState {
  const holder = globalThis as Record<symbol, SharedPreviewState | undefined>
  let state = holder[SHARED_STATE_SYMBOL]
  if (!state) {
    state = {
      activeCore: null,
      headlessCollection: false,
      reportChannelCleanup: null,
    }
    holder[SHARED_STATE_SYMBOL] = state
  }
  return state
}

// ============================================================================
// Inspect Element Utilities
// ============================================================================

/** CSS for the inspect highlight animation (injected once) */
let inspectStyleInjected = false

export function ensureInspectStyle(): void {
  if (inspectStyleInjected) return
  inspectStyleInjected = true
  const style = document.createElement('style')
  style.textContent = `
    @keyframes perf-inspect-flash {
      0%, 100% { outline-color: #f06; }
      33% { outline-color: #06f; }
      66% { outline-color: #f06; }
    }
    [data-perf-inspect] {
      outline: 3px solid #f06 !important;
      outline-offset: 2px !important;
      animation: perf-inspect-flash 0.6s ease-out !important;
    }
  `
  document.head.appendChild(style)
}

/** Handle inspect element request from panel */
export function handleInspectElement(selector: string): void {
  if (!selector || selector === 'unknown') return
  try {
    const element = document.querySelector(selector)
    if (element instanceof HTMLElement) {
      ensureInspectStyle()

      element.scrollIntoView({behavior: 'smooth', block: 'center'})

      // Use data attribute + CSS rule instead of inline styles
      // to avoid triggering StyleMutationCollector
      element.dataset.perfInspect = ''
      setTimeout(() => {
        delete element.dataset.perfInspect
      }, 600)

      console.log(
        '%c[Performance Panel] Inspecting element:',
        'color: #f06; font-weight: bold',
        element,
        `\nSelector: ${selector}`,
      )
    }
  } catch {
    // Invalid selector - ignore
  }
}

// ============================================================================
// Performance Monitor Core
// ============================================================================

/**
 * Framework-agnostic performance monitoring core.
 *
 * Manages the CollectorManager lifecycle, channel event handling,
 * and periodic metrics emission. Can be used by both the React
 * decorator (via hooks) and the universal decorator (via module-level state).
 */
export class PerformanceMonitorCore {
  /** The underlying collector manager instance */
  readonly manager: CollectorManager

  /** Current story ID for profiler association */
  storyId: string

  private metricsIntervalId: ReturnType<typeof setInterval> | null = null
  private sparklineIntervalId: ReturnType<typeof setInterval> | null = null
  private pendingReportRequests = new Map<ReturnType<typeof setTimeout>, string>()
  private containerElement: HTMLElement | null = null
  private containerCleanup: (() => void) | null = null
  private rootObserver: MutationObserver | null = null
  private rootDiscoveryTimeoutId: ReturnType<typeof setTimeout> | null = null
  private autoDiscoverRoot = false
  private channelCleanups: (() => void)[] = []
  private consumers = new Set<CollectionConsumer>()
  private isStarted = false
  private collectionStartedAt: number | null = null
  /** Active collection time from earlier start/stop segments whose metrics are still retained. */
  private accumulatedCollectionMs = 0
  private overheadTelemetry: OverheadTelemetry | undefined
  private budgets: PerformanceBudgets | undefined

  constructor(storyId: string, {overheadTelemetry}: {overheadTelemetry?: OverheadTelemetry} = {}) {
    this.storyId = storyId
    this.overheadTelemetry = overheadTelemetry
    this.manager = new CollectorManager({
      overheadTelemetry,
      onProfilerUpdate: (profilerStoryId, id, metrics) => {
        if (!this.consumers.has('panel')) return
        const payload = {id, metrics, storyId: profilerStoryId}
        this.overheadTelemetry?.measureSerialization(payload)
        addons.getChannel().emit(PERF_EVENTS.PROFILER_UPDATE, payload)
      },
    })
  }

  /** Acquire a collection lease for a consumer, starting collectors if needed. */
  acquireCollection(consumer: CollectionConsumer): void {
    this.consumers.add(consumer)
    this.#syncCollectionState()
  }

  /** Release a collection lease for a consumer, stopping collectors when none remain. */
  releaseCollection(consumer: CollectionConsumer): void {
    this.consumers.delete(consumer)
    this.#syncCollectionState()
  }

  /** Compute a raw metrics and React profiler snapshot for this core's story. */
  getSnapshot(): StoryMetricsSnapshot {
    const metrics = this.manager.computeMetrics()
    const profilers: Record<string, ReactMetrics> = {}
    for (const id of this.manager.getProfilerIds()) {
      const profilerMetrics = this.manager.getProfilerMetrics(id)
      if (profilerMetrics) {
        profilers[id] = {
          ...profilerMetrics,
          reactUpdateDurations: [...profilerMetrics.reactUpdateDurations],
          commitLagHistory: [...profilerMetrics.commitLagHistory],
        }
      }
    }
    return {
      storyId: this.storyId,
      metrics,
      profilers,
    }
  }

  /** Immediately recalculate container metrics (such as DOM element count). */
  refreshContainerMetrics(): void {
    if (!this.containerElement && this.autoDiscoverRoot && typeof document !== 'undefined') {
      const existing = document.getElementById('storybook-root')
      if (existing) {
        this.observeContainer(existing)
      }
    }
    this.manager.refreshContainerMetrics()
  }

  /** Set per-story budget overrides used when evaluating reports. */
  setBudgets(budgets: PerformanceBudgets | undefined): void {
    this.budgets = budgets
  }

  /** Evaluate the current story's performance report. */
  getReport(windowMs?: number, budgetsOverride?: PerformanceBudgets): PerformanceReport {
    // DOM counts are throttled by the container observer, so force a fresh count for every report path.
    this.refreshContainerMetrics()
    const snapshot = this.getSnapshot()
    const budgets =
      this.budgets && budgetsOverride ? {...this.budgets, ...budgetsOverride} : (budgetsOverride ?? this.budgets)
    const activeMs =
      this.accumulatedCollectionMs +
      (this.collectionStartedAt !== null ? performance.now() - this.collectionStartedAt : 0)
    const resolvedWindowMs = windowMs ?? Math.max(0, Math.round(activeMs))
    return evaluatePerformanceReport(snapshot.storyId, snapshot.metrics, snapshot.profilers, {
      collecting: this.manager.isRunning,
      windowMs: resolvedWindowMs,
      budgets,
    })
  }

  /** Handle a channel `REQUEST_REPORT` payload, optionally collecting for a requested window. */
  handleReportRequest(payload?: ReportRequestPayload): void {
    if (!this.isStarted || !payload?.requestId) return

    const channel = addons.getChannel()
    const requestId = payload.requestId

    if (payload.storyId && payload.storyId !== this.storyId) {
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {
        requestId,
        storyId: this.storyId,
        report: null,
        reason: 'story-mismatch',
      })
      return
    }

    const rawCollectMs =
      typeof payload.collectMs === 'number' && Number.isFinite(payload.collectMs) ? payload.collectMs : 0
    const collectMs = Math.max(0, Math.min(MAX_REPORT_COLLECT_MS, rawCollectMs))

    if (payload.reset) {
      this.reset()
    }

    if (collectMs > 0) {
      this.acquireCollection('channel')

      const timerId = setTimeout(() => {
        this.pendingReportRequests.delete(timerId)
        if (!this.isStarted) return
        const report = this.getReport()
        if (this.pendingReportRequests.size === 0) {
          this.releaseCollection('channel')
        }
        channel.emit(PERF_EVENTS.REPORT_RESPONSE, {requestId, storyId: this.storyId, report})
      }, collectMs)
      this.pendingReportRequests.set(timerId, requestId)
      return
    }

    const report = this.getReport()
    channel.emit(PERF_EVENTS.REPORT_RESPONSE, {requestId, storyId: this.storyId, report})
  }

  /** Cancel an in-flight windowed report request and release the channel lease if none remain. */
  cancelReportRequest(payload?: {requestId?: string}): void {
    const targetRequestId = payload?.requestId
    if (!targetRequestId) return

    let matched = false
    for (const [timerId, requestId] of this.pendingReportRequests) {
      if (requestId === targetRequestId) {
        clearTimeout(timerId)
        this.pendingReportRequests.delete(timerId)
        matched = true
      }
    }

    if (matched && this.pendingReportRequests.size === 0) {
      this.releaseCollection('channel')
    }
  }

  /** Set up channel listeners in Storybook Preview. Browser collectors begin when at least one consumer holds a lease. */
  start(): void {
    this.isStarted = true

    if (getSharedState().headlessCollection) {
      this.acquireCollection('headless')
    }

    // Outside a live Storybook Preview iframe (e.g. portable stories in Vitest,
    // Jest, or Playwright CT), no manager panel or dev-server RPC channel can attach.
    if (!isStorybookPreview()) {
      return
    }

    const channel = addons.getChannel()

    const emitMetrics = () => {
      const emit = () => {
        const computed = this.manager.computeMetrics()
        this.overheadTelemetry?.measureSerialization(computed)
        channel.emit(PERF_EVENTS.METRICS_UPDATE, computed)
      }
      if (this.overheadTelemetry) {
        this.overheadTelemetry.measureCallback('core.metrics-update', emit)
      } else {
        emit()
      }
    }

    const emitProfilers = () => {
      for (const id of this.manager.getProfilerIds()) {
        const metrics = this.manager.getProfilerMetrics(id)
        if (metrics) {
          const payload = {id, metrics, storyId: this.storyId}
          this.overheadTelemetry?.measureSerialization(payload)
          channel.emit(PERF_EVENTS.PROFILER_UPDATE, payload)
        }
      }
    }

    const handleRequestMetrics = () => {
      emitMetrics()
      if (this.consumers.has('panel')) {
        emitProfilers()
      }
    }

    const handleReset = () => {
      this.reset()
    }

    const handlePanelVisibility = (visible: boolean) => {
      if (visible) {
        this.acquireCollection('panel')
        emitMetrics()
        emitProfilers()
        this.#startLiveUpdates(emitMetrics)
      } else {
        this.#stopLiveUpdates()
        this.releaseCollection('panel')
      }
    }

    channel.on(PERF_EVENTS.REQUEST_METRICS, handleRequestMetrics)
    channel.on(PERF_EVENTS.RESET, handleReset)
    channel.on(PERF_EVENTS.PANEL_VISIBILITY, handlePanelVisibility)
    channel.on(PERF_EVENTS.INSPECT_ELEMENT, handleInspectElement)
    ensureReportChannelListener()

    this.channelCleanups = [
      () => {
        channel.off(PERF_EVENTS.REQUEST_METRICS, handleRequestMetrics)
      },
      () => {
        channel.off(PERF_EVENTS.RESET, handleReset)
      },
      () => {
        channel.off(PERF_EVENTS.PANEL_VISIBILITY, handlePanelVisibility)
      },
      () => {
        channel.off(PERF_EVENTS.INSPECT_ELEMENT, handleInspectElement)
      },
    ]

    channel.emit(PERF_EVENTS.REQUEST_PANEL_VISIBILITY)
  }

  /**
   * Stop all collectors and clean up resources.
   * Removes channel listeners and clears intervals and pending report timers.
   */
  stop(): void {
    this.#invalidatePendingReports('story-changed', false)

    this.consumers.clear()
    this.isStarted = false
    this.#stopLiveUpdates()
    this.#stopRootDiscovery()
    this.#stopContainerObservation()
    this.manager.stop()
    this.#endCollectionSegment()

    for (const cleanup of this.channelCleanups) {
      cleanup()
    }
    this.channelCleanups = []

    this.autoDiscoverRoot = false
    this.containerElement = null
  }

  /** Reset all collector metrics without changing lifecycle state. */
  reset(): void {
    this.#invalidatePendingReports('collection-reset')
    this.manager.reset()
    this.accumulatedCollectionMs = 0
    if (this.manager.isRunning) {
      this.collectionStartedAt = performance.now()
    }
  }

  #invalidatePendingReports(reason: 'story-changed' | 'collection-reset', releaseChannelLease = true): void {
    if (this.pendingReportRequests.size === 0) return

    const channel = addons.getChannel()
    for (const [timerId, requestId] of this.pendingReportRequests) {
      clearTimeout(timerId)
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {
        requestId,
        storyId: this.storyId,
        report: null,
        reason,
      })
    }
    this.pendingReportRequests.clear()
    if (releaseChannelLease) {
      this.releaseCollection('channel')
    }
  }

  #syncCollectionState(): void {
    if (this.consumers.size > 0 && !this.manager.isRunning) {
      this.manager.start()
      this.collectionStartedAt = performance.now()
      if (this.containerElement) {
        this.#startContainerObservation()
      } else {
        this.#startRootDiscovery()
      }
    } else if (this.consumers.size === 0 && this.manager.isRunning) {
      this.#stopRootDiscovery()
      this.#stopContainerObservation()
      this.manager.stop()
      this.#endCollectionSegment()
    }
  }

  /** Bank the elapsed time of the current run so retained metrics keep their full measurement window. */
  #endCollectionSegment(): void {
    if (this.collectionStartedAt !== null) {
      this.accumulatedCollectionMs += performance.now() - this.collectionStartedAt
      this.collectionStartedAt = null
    }
  }

  #startLiveUpdates(emitMetrics: () => void): void {
    if (!this.consumers.has('panel')) return
    this.metricsIntervalId ??= setInterval(emitMetrics, UPDATE_INTERVAL_MS)
    this.sparklineIntervalId ??= setInterval(() => {
      if (this.overheadTelemetry) {
        this.overheadTelemetry.measureCallback('core.sparkline-update', () => {
          this.manager.updateSparklineData()
        })
      } else {
        this.manager.updateSparklineData()
      }
    }, SPARKLINE_SAMPLE_INTERVAL_MS)
  }

  #stopLiveUpdates(): void {
    if (this.metricsIntervalId !== null) {
      clearInterval(this.metricsIntervalId)
      this.metricsIntervalId = null
    }
    if (this.sparklineIntervalId !== null) {
      clearInterval(this.sparklineIntervalId)
      this.sparklineIntervalId = null
    }
  }

  #startContainerObservation(): void {
    if (this.consumers.size === 0 || !this.containerElement || this.containerCleanup) return
    this.containerCleanup = this.manager.observeContainer(this.containerElement)
  }

  #stopContainerObservation(): void {
    this.containerCleanup?.()
    this.containerCleanup = null
  }

  #startRootDiscovery(): void {
    if (
      !this.autoDiscoverRoot ||
      this.consumers.size === 0 ||
      this.containerElement ||
      this.rootObserver ||
      typeof document === 'undefined'
    ) {
      return
    }

    const existing = document.getElementById('storybook-root')
    if (existing) {
      this.observeContainer(existing)
      return
    }

    const observer = new MutationObserver(() => {
      const root = document.getElementById('storybook-root')
      if (root) {
        this.#stopRootDiscovery()
        this.observeContainer(root)
      }
    })

    observer.observe(document.body, {childList: true, subtree: true})
    this.rootObserver = observer
    this.rootDiscoveryTimeoutId = setTimeout(() => {
      this.#stopRootDiscovery()
    }, ROOT_DISCOVERY_TIMEOUT_MS)
  }

  #stopRootDiscovery(): void {
    this.rootObserver?.disconnect()
    this.rootObserver = null
    if (this.rootDiscoveryTimeoutId !== null) {
      clearTimeout(this.rootDiscoveryTimeoutId)
      this.rootDiscoveryTimeoutId = null
    }
  }

  /**
   * Enable fallback discovery of `#storybook-root` when no `canvasElement` is supplied.
   * Synchronous lookup runs immediately; the `MutationObserver` fallback only attaches
   * while a consumer holds an active collection lease.
   */
  enableRootDiscovery(): void {
    this.autoDiscoverRoot = true
    if (this.containerElement || typeof document === 'undefined') return

    const existing = document.getElementById('storybook-root')
    if (existing) {
      this.observeContainer(existing)
      return
    }

    this.#startRootDiscovery()
  }

  /**
   * Register a DOM container for element counting and mutation tracking.
   * Observation is active only while at least one consumer holds a lease.
   */
  observeContainer(element: HTMLElement): () => void {
    this.#stopRootDiscovery()
    if (this.containerElement !== element) {
      this.#stopContainerObservation()
      this.containerElement = element
    }
    this.#startContainerObservation()

    return () => {
      if (this.containerElement !== element) return
      this.#stopContainerObservation()
      this.containerElement = null
    }
  }
}

// ============================================================================
// Active Core & Headless Collection State
// ============================================================================

/**
 * Ensure a single set of `REQUEST_REPORT` and non-story/docs navigation
 * listeners is attached to the current Storybook preview channel. Delegates
 * report requests to the active core when present, or immediately replies with
 * `report: null` when monitoring is disabled or no story is active.
 */
export function ensureReportChannelListener(): void {
  const shared = getSharedState()
  const channel = addons.getChannel()

  shared.reportChannelCleanup?.()

  const handleRequestReport = (payload?: ReportRequestPayload) => {
    if (!payload?.requestId) return

    if (!shared.activeCore) {
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {
        requestId: payload.requestId,
        report: null,
        reason: 'no-active-story',
      })
      return
    }

    shared.activeCore.handleReportRequest(payload)
  }

  const handleCancelReport = (payload?: {requestId?: string}) => {
    shared.activeCore?.cancelReportRequest(payload)
  }

  const handleDocsMode = () => {
    setActiveCore(null)
  }

  const handleSetCurrentStory = (payload?: unknown) => {
    if (
      payload &&
      typeof payload === 'object' &&
      'viewMode' in payload &&
      payload.viewMode !== undefined &&
      payload.viewMode !== 'story'
    ) {
      setActiveCore(null)
    }
  }

  channel.on(PERF_EVENTS.REQUEST_REPORT, handleRequestReport)
  channel.on(PERF_EVENTS.CANCEL_REPORT, handleCancelReport)
  channel.on('docsPrepared', handleDocsMode)
  channel.on('setCurrentStory', handleSetCurrentStory)

  shared.reportChannelCleanup = () => {
    channel.off(PERF_EVENTS.REQUEST_REPORT, handleRequestReport)
    channel.off(PERF_EVENTS.CANCEL_REPORT, handleCancelReport)
    channel.off('docsPrepared', handleDocsMode)
    channel.off('setCurrentStory', handleSetCurrentStory)
  }
}

/**
 * Returns true when running inside a live Storybook Preview runtime (`storybook dev`
 * or `storybook build`), where a manager panel or dev-server report channel can attach.
 * Returns false in portable-story / headless test runners (Vitest, Jest, Playwright CT, etc.).
 */
export function isStorybookPreview(): boolean {
  return '__STORYBOOK_PREVIEW__' in globalThis
}

/**
 * Returns true when decorators should take the zero-cost no-op path: running
 * outside a live Storybook Preview runtime with neither global headless
 * collection nor per-story `parameters.performancePanel.report` enabled.
 */
export function shouldSkipPreviewMonitoring(params: PerformancePanelParameters | undefined): boolean {
  return !isStorybookPreview() && !isHeadlessCollectionEnabled() && !params?.report
}

/**
 * Best-effort preview channel listener registration (invoked from Storybook's
 * `beforeAll` hook) so direct docs-page loads (where story decorators never run)
 * still respond to `REQUEST_REPORT` with `reason: 'no-active-story'`.
 */
export function installPreviewReportListener(): void {
  if (typeof window === 'undefined' || !isStorybookPreview()) return
  try {
    ensureReportChannelListener()
  } catch {
    // Channel not initialized yet
  }
}

/** Get the currently active performance monitoring core (if any). */
export function getActiveCore(): PerformanceMonitorCore | null {
  return getSharedState().activeCore
}

/**
 * Set the active core. Stops the previous core if different.
 * Pass `null` to clear without setting a replacement.
 */
export function setActiveCore(core: PerformanceMonitorCore | null): void {
  const shared = getSharedState()
  if (shared.activeCore && shared.activeCore !== core) {
    shared.activeCore.stop()
  }
  shared.activeCore = core
}

/** Enable or disable headless collection across stories (for Vitest/CI/Playwright). */
export function setHeadlessCollection(enabled: boolean): void {
  const shared = getSharedState()
  shared.headlessCollection = enabled
  if (shared.activeCore) {
    if (enabled) {
      shared.activeCore.acquireCollection('headless')
    } else {
      shared.activeCore.releaseCollection('headless')
    }
  }
}

/** Whether headless collection is currently enabled. */
export function isHeadlessCollectionEnabled(): boolean {
  return getSharedState().headlessCollection
}

/**
 * Compute a raw metrics snapshot for the active story, or `null` if none is active.
 *
 * @experimental
 */
export function getStoryMetricsSnapshot(): StoryMetricsSnapshot | null {
  return getActiveCore()?.getSnapshot() ?? null
}

/**
 * Evaluate a structured `PerformanceReport` for the active story, or `null` if none is active.
 *
 * @experimental
 */
export function getStoryPerformanceReport(options?: {budgets?: PerformanceBudgets}): PerformanceReport | null {
  return getActiveCore()?.getReport(undefined, options?.budgets) ?? null
}

/**
 * Evaluate a compact `PerformanceReportSummary` for the active story, or `null` if none is active.
 *
 * @experimental
 */
export function getStoryPerformanceSummaryReport(options?: {
  budgets?: PerformanceBudgets
}): PerformanceReportSummary | null {
  const report = getStoryPerformanceReport(options)
  return report ? summarizePerformanceReport(report) : null
}

// ============================================================================
// Browser Bridge
// ============================================================================

function installBrowserBridge(): void {
  if (typeof globalThis === 'undefined') return
  if (Object.prototype.hasOwnProperty.call(globalThis, '__STORYBOOK_PERFORMANCE__')) return

  const bridge: StorybookPerformanceBridge = Object.freeze({
    getMetrics: getStoryMetricsSnapshot,
    getReport: getStoryPerformanceReport,
    getSummaryReport: getStoryPerformanceSummaryReport,
    enableHeadlessCollection: () => {
      setHeadlessCollection(true)
    },
    disableHeadlessCollection: () => {
      setHeadlessCollection(false)
    },
  })

  Object.defineProperty(globalThis, '__STORYBOOK_PERFORMANCE__', {
    value: bridge,
    writable: false,
    enumerable: false,
    configurable: true,
  })
}

installBrowserBridge()
