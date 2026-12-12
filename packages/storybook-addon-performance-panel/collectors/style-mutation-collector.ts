/**
 * @fileoverview Style mutation and DOM churn metrics collector
 * @module collectors/StyleMutationCollector
 */

import type {OverheadTelemetry} from '../core/overhead-telemetry'
import {THRASHING_FRAME_THRESHOLD, THRASHING_STYLE_WRITE_WINDOW} from './constants'
import type {MetricCollector} from './types'
import {addToWindow} from './utils'

export const DOM_MUTATION_SAMPLE_INTERVAL_MS = 200

export interface StyleMetrics {
  styleWrites: number
  cssVarChanges: number
  domMutationFrames: number[]
  domMutationSampleDurationsMs: number[]
  thrashingScore: number
}

/**
 * Collects style mutation and DOM churn metrics.
 *
 * Tracks:
 * - Style attribute mutations
 * - CSS variable changes
 * - DOM mutations in fixed 200ms sample windows
 * - Layout thrashing score
 */
export class StyleMutationCollector implements MetricCollector<StyleMetrics> {
  #styleWrites = 0
  #cssVarChanges = 0
  #domMutationFrames: number[] = []
  #thrashingScore = 0
  #styleWriteCount = 0
  #lastStyleWriteTime = 0
  #domMutationCount = 0
  #domMutationSampleDurationsMs: number[] = []
  #lastDomMutationSampleTime = 0

  #observer: MutationObserver | null = null
  #sampleInterval: ReturnType<typeof setInterval> | null = null
  #container: HTMLElement | null = null
  #overheadTelemetry: OverheadTelemetry | undefined

  constructor(overheadTelemetry?: OverheadTelemetry) {
    this.#overheadTelemetry = overheadTelemetry
  }

  setContainer(container: HTMLElement | null): void {
    if (this.#container === container) return
    this.#container = container
    this.#observeContainer()
  }

  start(): void {
    // Single observer for both style and DOM mutations
    this.#observer = new MutationObserver(mutations => {
      const processMutations = () => {
        this.#overheadTelemetry?.recordScan('style.mutation-records', mutations.length)
        for (const mutation of mutations) {
          if (mutation.type === 'attributes' && mutation.attributeName === 'style') {
            this.#styleWrites++
            this.#styleWriteCount++
            this.#lastStyleWriteTime = performance.now()

            // Count CSS variable changes by diffing old vs new style
            const target = mutation.target as HTMLElement
            const newValue = target.getAttribute('style') ?? ''
            const oldValue = mutation.oldValue ?? ''
            const newVars = newValue.match(/--[\w-]+\s*:[^;]*/g)
            const oldVars = oldValue.match(/--[\w-]+\s*:[^;]*/g)
            if (newVars) {
              const oldSet = new Set(oldVars?.map(s => s.trim()))
              for (const v of newVars) {
                if (!oldSet.has(v.trim())) this.#cssVarChanges++
              }
            }
          } else if (mutation.type === 'childList') {
            this.#domMutationCount += mutation.addedNodes.length + mutation.removedNodes.length
          } else if (mutation.type === 'attributes' && mutation.attributeName !== 'style') {
            this.#domMutationCount++
          }
        }
      }

      if (this.#overheadTelemetry) {
        this.#overheadTelemetry.measureCallback('style.mutations', processMutations)
      } else {
        processMutations()
      }
    })
    this.#observeContainer()

    // Sample DOM mutations periodically
    this.#lastDomMutationSampleTime = performance.now()
    this.#sampleInterval = setInterval(() => {
      const sampleMutations = () => {
        const now = performance.now()
        const elapsedMs = Math.max(1, now - this.#lastDomMutationSampleTime)
        this.#lastDomMutationSampleTime = now
        addToWindow(this.#domMutationFrames, this.#domMutationCount, 30)
        addToWindow(this.#domMutationSampleDurationsMs, elapsedMs, 30)
        this.#domMutationCount = 0
      }
      if (this.#overheadTelemetry) {
        this.#overheadTelemetry.measureCallback('style.sample', sampleMutations)
      } else {
        sampleMutations()
      }
    }, DOM_MUTATION_SAMPLE_INTERVAL_MS)
  }

  #observeContainer(): void {
    this.#observer?.disconnect()
    if (!this.#observer || !this.#container) return

    this.#observer.observe(this.#container, {
      childList: true,
      attributes: true,
      attributeOldValue: true,
      subtree: true,
      attributeFilter: ['style', 'class', 'id', 'data-state', 'aria-expanded', 'aria-hidden', 'hidden', 'disabled'],
    })
  }

  stop(): void {
    this.#observer?.disconnect()
    if (this.#sampleInterval) clearInterval(this.#sampleInterval)
    this.#observer = null
    this.#sampleInterval = null
  }

  reset(): void {
    this.#styleWrites = 0
    this.#cssVarChanges = 0
    this.#domMutationFrames = []
    this.#thrashingScore = 0
    this.#styleWriteCount = 0
    this.#domMutationCount = 0
    this.#domMutationSampleDurationsMs = []
    this.#lastDomMutationSampleTime = this.#observer ? performance.now() : 0
  }

  /** Call on each frame to check for thrashing */
  checkThrashing(frameTime: number): void {
    const now = performance.now()
    const timeSinceLastWrite = now - this.#lastStyleWriteTime
    const hadRecentStyleWrite = this.#styleWriteCount > 0 && timeSinceLastWrite < THRASHING_STYLE_WRITE_WINDOW

    if (hadRecentStyleWrite && frameTime > THRASHING_FRAME_THRESHOLD) {
      this.#thrashingScore++
    }

    this.#styleWriteCount = 0
  }

  getMetrics(): StyleMetrics {
    // Include elapsed idle time after the last sample, otherwise a mostly idle window overstates the rate.
    const partialElapsedMs = performance.now() - this.#lastDomMutationSampleTime
    const hasPartialSample =
      this.#observer !== null &&
      (this.#domMutationCount > 0 || (this.#domMutationFrames.length > 0 && partialElapsedMs > 0))
    return {
      styleWrites: this.#styleWrites,
      cssVarChanges: this.#cssVarChanges,
      domMutationFrames: hasPartialSample
        ? [...this.#domMutationFrames, this.#domMutationCount]
        : [...this.#domMutationFrames],
      domMutationSampleDurationsMs: hasPartialSample
        ? [...this.#domMutationSampleDurationsMs, Math.max(1, partialElapsedMs)]
        : [...this.#domMutationSampleDurationsMs],
      thrashingScore: this.#thrashingScore,
    }
  }
}
