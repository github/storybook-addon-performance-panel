/**
 * @fileoverview Long Animation Frame (LoAF) metrics collector
 * @module collectors/LongAnimationFrameCollector
 *
 * Collects metrics from the Long Animation Frames API, which provides
 * detailed attribution for what caused long frames (>50ms).
 *
 * @see https://w3c.github.io/long-animation-frames/
 */

import type {OverheadTelemetry} from '../core/overhead-telemetry'
import type {LoAFDetails, LoAFScriptAttribution} from '../core/performance-types'
import {ATTRIBUTION_LABEL_MAX_LENGTH, ATTRIBUTION_URL_MAX_LENGTH, limitAttributionString} from './attribution'
import type {MetricCollector} from './types'
import {addToWindow, computeAverage, computeP95} from './utils'

/** Rolling window size for LoAF duration history */
const LOAF_HISTORY_WINDOW = 50

/**
 * Long Animation Frame entry interface
 * @see https://w3c.github.io/long-animation-frames/#sec-PerformanceLongAnimationFrameTiming
 */
interface PerformanceLongAnimationFrameTiming extends PerformanceEntry {
  /** Time spent rendering (ms) */
  renderStart: DOMHighResTimeStamp
  /** Time when styles were recalculated */
  styleAndLayoutStart: DOMHighResTimeStamp
  /** Total blocking duration - time beyond 50ms threshold */
  blockingDuration: DOMHighResTimeStamp
  /** First UI event timestamp during this frame */
  firstUIEventTimestamp: DOMHighResTimeStamp
  /** Scripts that contributed to this long frame */
  scripts?: readonly PerformanceScriptTiming[]
}

/**
 * Script timing entry from LoAF
 */
interface PerformanceScriptTiming extends PerformanceEntry {
  /** Script source URL */
  sourceURL: string
  /** Function name */
  sourceFunctionName: string
  /** Character position in source */
  sourceCharPosition: number
  /** Type of invocation */
  invokerType: string
  /** Invoker name */
  invoker: string
  /** When execution started */
  executionStart: DOMHighResTimeStamp
  /** Duration of script execution */
  duration: number
  /** Time forced style/layout took */
  forcedStyleAndLayoutDuration?: DOMHighResTimeStamp
  /** Window attribution */
  window: Window | null
  /** Window attribution string */
  windowAttribution: string
}

/**
 * Metrics collected by the LongAnimationFrameCollector.
 */
export interface LongAnimationFrameMetrics {
  /** Whether Long Animation Frames API is supported */
  loafSupported: boolean
  /** Total count of long animation frames observed */
  loafCount: number
  /** Total blocking duration across all LoAFs (ms) */
  totalLoafBlockingDuration: number
  /** Duration of the longest observed LoAF (ms) */
  longestLoafDuration: number
  /** Blocking duration of the longest LoAF (ms) */
  longestLoafBlockingDuration: number
  /** Average LoAF duration (ms) */
  avgLoafDuration: number
  /** P95 LoAF duration (ms) */
  p95LoafDuration: number
  /** Count of LoAFs with script attribution */
  loafsWithScripts: number
  /** Count of LoAFs with native forced style/layout attribution */
  loafsWithForcedStyleAndLayout: number
  /** Most recent LoAF details for debugging */
  lastLoaf: LoAFDetails | null
  /** Details about the worst (longest) LoAF */
  worstLoaf: LoAFDetails | null
}

/**
 * Minimal window interface required to observe Long Animation Frames.
 */
export type LoAFObserverWindow = Pick<Window & typeof globalThis, 'PerformanceObserver'> & {
  performance: Pick<Performance, 'now'>
}

/**
 * Optional overrides for LongAnimationFrameCollector window resolution.
 */
export interface LongAnimationFrameCollectorOptions {
  /** Override the window used to construct PerformanceObserver and read performance.now() (defaults to same-origin window.top). */
  observerWindow?: LoAFObserverWindow | null
  /** Override the preview window used to attribute scripts when observing window.top (defaults to window). */
  previewWindow?: Window | null
}

/**
 * Resolve the default window to observe for LoAF entries.
 * Chromium only dispatches `long-animation-frame` entries to the top-level document,
 * so inside a same-origin iframe (such as Storybook's preview iframe) we observe `window.top`.
 * In a cross-origin iframe, accessing `window.top` throws a SecurityError and we return `null`.
 */
function resolveDefaultLoafWindow(): LoAFObserverWindow | null {
  if (typeof window === 'undefined') return null
  if (!window.top || window === window.top) return window
  try {
    const topWin = window.top as Window & Partial<typeof globalThis>
    if (typeof topWin.PerformanceObserver === 'function' && typeof topWin.performance.now === 'function') {
      return topWin as LoAFObserverWindow
    }
    return null
  } catch {
    return null
  }
}

/**
 * Collects Long Animation Frame metrics using PerformanceObserver.
 *
 * The Long Animation Frames API provides detailed attribution for what
 * caused frames to exceed 50ms, including:
 * - Total frame duration and blocking duration
 * - Render and style/layout timing
 * - Script attribution (which scripts contributed)
 *
 * This is more detailed than Long Tasks API and specifically targets
 * animation/rendering performance.
 *
 * @see https://web.dev/articles/long-animation-frames
 */
export class LongAnimationFrameCollector implements MetricCollector<LongAnimationFrameMetrics> {
  #loafSupported = false
  #loafCount = 0
  #totalBlockingDuration = 0
  #longestLoafDuration = 0
  #longestLoafBlockingDuration = 0
  #loafDurations: number[] = []
  #loafsWithScripts = 0
  #loafsWithForcedStyleAndLayout = 0
  #lastLoaf: LongAnimationFrameMetrics['lastLoaf'] = null
  #worstLoaf: LongAnimationFrameMetrics['worstLoaf'] = null
  /** Entries before this timestamp belong to an earlier story or reset. */
  #epochMs = 0
  /** Set by reset(): a frame that began before an explicit reset must not leak its pre-reset work into the new report. */
  #epochFromReset = false
  #hasStarted = false

  #observerWindow: LoAFObserverWindow | null
  #previewWindow: Window | null
  #observer: PerformanceObserver | null = null
  #pageHideTarget: Window | null = null
  #overheadTelemetry: OverheadTelemetry | undefined

  constructor(overheadTelemetry?: OverheadTelemetry, options?: LongAnimationFrameCollectorOptions) {
    this.#overheadTelemetry = overheadTelemetry
    this.#previewWindow =
      options?.previewWindow !== undefined ? options.previewWindow : typeof window !== 'undefined' ? window : null
    this.#observerWindow = options?.observerWindow !== undefined ? options.observerWindow : resolveDefaultLoafWindow()
    this.#loafSupported = this.#checkSupport()
    this.#epochMs = this.#now()
  }

  #now(): number {
    return this.#observerWindow?.performance.now() ?? 0
  }

  #checkSupport(): boolean {
    try {
      return this.#observerWindow?.PerformanceObserver.supportedEntryTypes.includes('long-animation-frame') ?? false
    } catch {
      return false
    }
  }

  start(): void {
    if (!this.#loafSupported || !this.#observerWindow || this.#observer) return

    const isFirstStart = !this.#hasStarted
    this.#hasStarted = true
    if (!isFirstStart) {
      this.#epochMs = this.#now()
    }

    try {
      this.#observer = new this.#observerWindow.PerformanceObserver(list => {
        const processEntries = () => {
          for (const entry of list.getEntries()) {
            this.#processEntry(entry as PerformanceLongAnimationFrameTiming)
          }
        }
        if (this.#overheadTelemetry) {
          this.#overheadTelemetry.measureCallback('loaf.entries', processEntries)
        } else {
          processEntries()
        }
      })
      this.#observer.observe({type: 'long-animation-frame', buffered: isFirstStart})

      // An observer on another window outlives a preview reload and would retain this collector and the old realm.
      if (this.#previewWindow !== null && (this.#observerWindow as unknown) !== (this.#previewWindow as unknown)) {
        this.#previewWindow.addEventListener('pagehide', this.#handlePreviewPageHide)
        this.#pageHideTarget = this.#previewWindow
      }
    } catch {
      this.#observer = null
      this.#loafSupported = false
    }
  }

  #processEntry(entry: PerformanceLongAnimationFrameTiming): void {
    // Before any reset, compare the frame end time since a story's mount frame begins before the decorator constructs
    // the collector. After a reset, require the frame to start in the new epoch so pre-reset work is not counted.
    const outsideEpoch = this.#epochFromReset
      ? entry.startTime < this.#epochMs
      : entry.startTime + entry.duration <= this.#epochMs
    if (outsideEpoch) return

    const rawScripts = entry.scripts ?? []
    let scripts: readonly PerformanceScriptTiming[]
    if ((this.#observerWindow as unknown) !== (this.#previewWindow as unknown) && this.#previewWindow !== null) {
      if (rawScripts.length > 0) {
        const previewScripts = rawScripts.filter(script => script.window === this.#previewWindow)
        // Skip frames whose scripts all belong to the Storybook manager or another frame.
        if (previewScripts.length === 0) return
        scripts = previewScripts
      } else {
        scripts = []
      }
    } else {
      scripts = rawScripts
    }

    this.#loafCount++
    this.#totalBlockingDuration += entry.blockingDuration

    addToWindow(this.#loafDurations, entry.duration, LOAF_HISTORY_WINDOW)

    // Track scripts
    if (scripts.length > 0) {
      this.#loafsWithScripts++
    }

    // Extract top contributing script (longest duration)
    let topScript: LoAFScriptAttribution | null = null
    if (scripts.length > 0) {
      const sortedScripts = [...scripts].sort((a, b) => b.duration - a.duration)
      const top = sortedScripts[0]
      if (top) {
        topScript = {
          sourceURL: limitAttributionString(top.sourceURL, 'unknown', ATTRIBUTION_URL_MAX_LENGTH),
          sourceFunctionName: limitAttributionString(top.sourceFunctionName, 'anonymous', ATTRIBUTION_LABEL_MAX_LENGTH),
          sourceCharPosition: top.sourceCharPosition,
          invokerType: limitAttributionString(top.invokerType, 'unknown', ATTRIBUTION_LABEL_MAX_LENGTH),
          invoker: limitAttributionString(top.invoker, 'unknown', ATTRIBUTION_LABEL_MAX_LENGTH),
          executionStart: top.executionStart,
          duration: top.duration,
          forcedStyleAndLayoutDuration: top.forcedStyleAndLayoutDuration ?? 0,
        }
      }
    }

    const forcedStyleAndLayoutDuration = scripts.reduce(
      (total, script) => total + (script.forcedStyleAndLayoutDuration ?? 0),
      0,
    )
    if (forcedStyleAndLayoutDuration > 0) {
      this.#loafsWithForcedStyleAndLayout++
    }

    // Build frame details
    const frameDetails = {
      duration: entry.duration,
      blockingDuration: entry.blockingDuration,
      renderStart: entry.renderStart,
      styleAndLayoutStart: entry.styleAndLayoutStart,
      scriptCount: scripts.length,
      forcedStyleAndLayoutDuration,
      topScript,
    }

    // Always update last LoAF for real-time debugging
    this.#lastLoaf = frameDetails

    // Update worst LoAF if this is longer
    if (entry.duration > this.#longestLoafDuration) {
      this.#longestLoafDuration = entry.duration
      this.#longestLoafBlockingDuration = entry.blockingDuration
      this.#worstLoaf = frameDetails
    }
  }

  stop(): void {
    this.#pageHideTarget?.removeEventListener('pagehide', this.#handlePreviewPageHide)
    this.#pageHideTarget = null
    this.#observer?.disconnect()
    this.#observer = null
  }

  #handlePreviewPageHide = (event: PageTransitionEvent): void => {
    // A persisted page may be restored from the back/forward cache, so keep observing.
    if (event.persisted) return
    this.stop()
  }

  reset(): void {
    this.#loafCount = 0
    this.#totalBlockingDuration = 0
    this.#longestLoafDuration = 0
    this.#longestLoafBlockingDuration = 0
    this.#loafDurations = []
    this.#loafsWithScripts = 0
    this.#loafsWithForcedStyleAndLayout = 0
    this.#lastLoaf = null
    this.#worstLoaf = null
    this.#epochMs = this.#now()
    this.#epochFromReset = true
  }

  getMetrics(): LongAnimationFrameMetrics {
    return {
      loafSupported: this.#loafSupported,
      loafCount: this.#loafCount,
      totalLoafBlockingDuration: Math.round(this.#totalBlockingDuration),
      longestLoafDuration: Math.round(this.#longestLoafDuration),
      longestLoafBlockingDuration: Math.round(this.#longestLoafBlockingDuration),
      avgLoafDuration: Math.round(computeAverage(this.#loafDurations)),
      p95LoafDuration: Math.round(computeP95(this.#loafDurations)),
      loafsWithScripts: this.#loafsWithScripts,
      loafsWithForcedStyleAndLayout: this.#loafsWithForcedStyleAndLayout,
      lastLoaf: this.#lastLoaf,
      worstLoaf: this.#worstLoaf,
    }
  }
}
