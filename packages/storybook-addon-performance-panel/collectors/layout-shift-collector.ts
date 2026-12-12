/**
 * @fileoverview Layout shift (CLS) metrics collector using session windowing
 * @module collectors/LayoutShiftCollector
 *
 * Implements the proper CLS calculation per Core Web Vitals spec:
 * - Session windowing: max 1s gap between shifts, max 5s session duration
 * - CLS = maximum session window value (not cumulative across all sessions)
 *
 * @see https://web.dev/articles/cls
 * @see https://web.dev/articles/evolving-cls
 */

import type {OverheadTelemetry} from '../core/overhead-telemetry'
import type {AttributionRect, LayoutShiftAttribution} from '../core/performance-types'
import {addBoundedAttribution, ATTRIBUTION_SOURCE_LIMIT, getElementSelector} from './attribution'
import type {MetricCollector} from './types'

export interface LayoutMetrics {
  /** Whether the Layout Instability API is supported; unsupported browsers leave the score at zero */
  layoutShiftSupported: boolean
  /** CLS score (maximum session window value per spec) */
  layoutShiftScore: number
  /** Total number of layout shift events (excluding user-initiated) */
  layoutShiftCount: number
  /** Current session's CLS value (for real-time display) */
  currentSessionScore: number
  /** Number of completed sessions */
  sessionCount: number
  /** Recent layout shifts with bounded source attribution */
  layoutShiftAttribution: LayoutShiftAttribution[]
}

// These are in a later version of TypeScript's DOM lib, so we redefine them here
interface NativeLayoutShiftSource {
  /** The DOM node that shifted. May be null if not exposed. */
  node: Node | null

  /** Fraction of viewport the element moved horizontally. */
  previousRect: DOMRectReadOnly

  /** Fraction of viewport the element moved vertically. */
  currentRect: DOMRectReadOnly
}

interface LayoutShift extends PerformanceEntry {
  /** True if the shift had recent user input before it. */
  hadRecentInput: boolean

  /** The shift score for this entry. */
  value: number

  /** Sources contributing to this layout shift. */
  sources?: readonly NativeLayoutShiftSource[]
}

/** Maximum gap between shifts in a session (1 second) */
const SESSION_GAP_MS = 1000
/** Maximum duration of a session window (5 seconds) */
const SESSION_MAX_DURATION_MS = 5000

/**
 * Collects Cumulative Layout Shift (CLS) metrics using session windowing.
 *
 * Per the Core Web Vitals spec, CLS uses session windows:
 * - A session is a group of layout shifts with <1s gaps
 * - A session cannot exceed 5s total duration
 * - CLS is the maximum session window value
 *
 * @see https://web.dev/articles/evolving-cls
 */
export class LayoutShiftCollector implements MetricCollector<LayoutMetrics> {
  /** Maximum session window value (the actual CLS score) */
  #maxSessionScore = 0
  /** Current session's cumulative score */
  #currentSessionScore = 0
  /** First entry's startTime in current session */
  #sessionFirstEntryTime: number | null = null
  /** Last entry's startTime in current session */
  #sessionLastEntryTime: number | null = null
  /** Total count of layout shift events */
  #layoutShiftCount = 0
  /** Number of completed sessions */
  #sessionCount = 0
  #layoutShiftAttribution: LayoutShiftAttribution[] = []
  /** Entries before this timestamp belong to an earlier story or reset. */
  #epochMs = 0
  #hasStarted = false
  #layoutShiftSupported = false

  #observer: PerformanceObserver | null = null
  #overheadTelemetry: OverheadTelemetry | undefined

  constructor(overheadTelemetry?: OverheadTelemetry) {
    this.#overheadTelemetry = overheadTelemetry
    this.#epochMs = typeof performance !== 'undefined' ? performance.now() : 0
    this.#layoutShiftSupported = this.#checkSupport()
  }

  #checkSupport(): boolean {
    try {
      return PerformanceObserver.supportedEntryTypes.includes('layout-shift')
    } catch {
      return false
    }
  }

  start(): void {
    if (this.#observer) return

    const isFirstStart = !this.#hasStarted
    this.#hasStarted = true
    if (!isFirstStart) {
      this.#epochMs = typeof performance !== 'undefined' ? performance.now() : 0
    }

    try {
      this.#observer = new PerformanceObserver(list => {
        const processEntries = () => {
          for (const entry of list.getEntries()) {
            this.#processEntry(entry as LayoutShift)
          }
        }
        if (this.#overheadTelemetry) {
          this.#overheadTelemetry.measureCallback('layout-shift.entries', processEntries)
        } else {
          processEntries()
        }
      })
      this.#observer.observe({type: 'layout-shift', buffered: isFirstStart})
    } catch {
      this.#observer = null
      /* Not supported */
    }
  }

  #processEntry(entry: LayoutShift): void {
    if (entry.startTime < this.#epochMs) return

    // Only count layout shifts without recent user input (per CLS spec)
    if (entry.hadRecentInput) return

    this.#layoutShiftCount++

    const sources = (entry.sources ?? []).slice(0, ATTRIBUTION_SOURCE_LIMIT).map(source => ({
      selector: getElementSelector(source.node),
      previousRect: this.#toAttributionRect(source.previousRect),
      currentRect: this.#toAttributionRect(source.currentRect),
    }))
    if (sources.length > 0) {
      addBoundedAttribution(this.#layoutShiftAttribution, {
        startTime: Math.max(0, entry.startTime - this.#epochMs),
        score: Math.round(entry.value * 10000) / 10000,
        sources,
      })
    }

    // Check if this entry belongs to the current session or starts a new one
    const shouldStartNewSession =
      this.#sessionFirstEntryTime === null ||
      this.#sessionLastEntryTime === null ||
      // Gap from last entry exceeds 1 second
      entry.startTime - this.#sessionLastEntryTime >= SESSION_GAP_MS ||
      // Session duration would exceed 5 seconds
      entry.startTime - this.#sessionFirstEntryTime >= SESSION_MAX_DURATION_MS

    if (shouldStartNewSession) {
      // Finalize previous session if it existed
      if (this.#currentSessionScore > 0) {
        this.#sessionCount++
        // Update max if this session was worse
        if (this.#currentSessionScore > this.#maxSessionScore) {
          this.#maxSessionScore = this.#currentSessionScore
        }
      }

      // Start new session
      this.#currentSessionScore = entry.value
      this.#sessionFirstEntryTime = entry.startTime
    } else {
      // Continue current session
      this.#currentSessionScore += entry.value
    }

    this.#sessionLastEntryTime = entry.startTime

    // Always update max to include current session (for real-time display)
    // This ensures we show the worst CLS even if session hasn't "closed"
    if (this.#currentSessionScore > this.#maxSessionScore) {
      this.#maxSessionScore = this.#currentSessionScore
    }
  }

  stop(): void {
    this.#observer?.disconnect()
    this.#observer = null
  }

  reset(): void {
    this.#maxSessionScore = 0
    this.#currentSessionScore = 0
    this.#sessionFirstEntryTime = null
    this.#sessionLastEntryTime = null
    this.#layoutShiftCount = 0
    this.#sessionCount = 0
    this.#layoutShiftAttribution = []
    this.#epochMs = typeof performance !== 'undefined' ? performance.now() : 0
  }

  getMetrics(): LayoutMetrics {
    return {
      layoutShiftSupported: this.#layoutShiftSupported,
      layoutShiftScore: Math.round(this.#maxSessionScore * 10000) / 10000,
      layoutShiftCount: this.#layoutShiftCount,
      currentSessionScore: Math.round(this.#currentSessionScore * 10000) / 10000,
      sessionCount: this.#sessionCount,
      layoutShiftAttribution: this.#layoutShiftAttribution.map(attribution => ({
        ...attribution,
        sources: attribution.sources.map(source => ({...source})),
      })),
    }
  }

  #toAttributionRect(rect: DOMRectReadOnly): AttributionRect {
    return {
      x: Math.round(rect.x * 10) / 10,
      y: Math.round(rect.y * 10) / 10,
      width: Math.round(rect.width * 10) / 10,
      height: Math.round(rect.height * 10) / 10,
    }
  }
}
