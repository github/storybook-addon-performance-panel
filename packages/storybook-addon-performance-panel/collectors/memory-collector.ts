/**
 * @fileoverview Memory usage metrics collector
 * @module collectors/MemoryCollector
 */

import {SPARKLINE_HISTORY_SIZE} from './constants'
import type {MetricCollector} from './types'
import {addToWindow, getMemoryMB} from './utils'

const GC_SAMPLE_MIN_INTERVAL_MS = 200

export interface MemoryMetrics {
  baselineMemoryMB: number | null
  peakMemoryMB: number | null
  lastMemoryMB: number | null
  memoryHistory: number[]
  gcPressure: number
}

/**
 * Collects memory usage metrics (Chrome only).
 *
 * Tracks:
 * - Current heap usage
 * - Baseline and peak
 * - Memory history for sparklines
 * - GC pressure (allocation rate)
 */
export class MemoryCollector implements MetricCollector<MemoryMetrics> {
  #baselineMemoryMB: number | null = null
  #peakMemoryMB: number | null = null
  #lastMemoryMB: number | null = null
  #memoryHistory: number[] = []
  #gcPressure = 0
  #lastGcCheckTime = 0
  #lastGcMemory: number | null = null
  #hasStarted = false

  start(): void {
    const memory = getMemoryMB()
    const isFirstStart = !this.#hasStarted
    this.#hasStarted = true
    // Resuming keeps the baseline and peak so growth before a pause still counts; only reset() re-baselines.
    if (isFirstStart) {
      this.#baselineMemoryMB = memory
      this.#peakMemoryMB = memory
    }
    this.#lastMemoryMB = memory
    this.#lastGcCheckTime = performance.now()
    this.#lastGcMemory = memory
  }

  stop(): void {
    // No cleanup needed
  }

  reset(): void {
    const memory = getMemoryMB()
    this.#baselineMemoryMB = memory
    this.#peakMemoryMB = memory
    this.#lastMemoryMB = memory
    this.#memoryHistory = []
    this.#gcPressure = 0
    this.#lastGcCheckTime = performance.now()
    this.#lastGcMemory = memory
  }

  /** Sample current memory without recording a sparkline history point. */
  sample(): number | null {
    const memory = getMemoryMB()
    if (memory === null) return null

    this.#lastMemoryMB = memory
    if (this.#baselineMemoryMB === null) this.#baselineMemoryMB = memory
    if (this.#peakMemoryMB === null || memory > this.#peakMemoryMB) {
      this.#peakMemoryMB = memory
    }

    // Update GC pressure using already-read value
    this.#updateGcPressure(memory)
    return memory
  }

  /** Call periodically to update memory metrics and sparkline history. */
  update(): void {
    const memory = this.sample()
    if (memory === null) return

    addToWindow(this.#memoryHistory, memory, SPARKLINE_HISTORY_SIZE)
  }

  getMetrics(): MemoryMetrics {
    return {
      baselineMemoryMB: this.#baselineMemoryMB,
      peakMemoryMB: this.#peakMemoryMB,
      lastMemoryMB: this.#lastMemoryMB,
      memoryHistory: this.#memoryHistory,
      gcPressure: this.#gcPressure,
    }
  }

  #updateGcPressure(currentMemory: number): void {
    const now = performance.now()
    if (this.#lastGcMemory !== null) {
      const elapsedMs = now - this.#lastGcCheckTime
      if (elapsedMs < GC_SAMPLE_MIN_INTERVAL_MS) return

      const timeDelta = elapsedMs / 1000 // seconds
      const memoryDelta = currentMemory - this.#lastGcMemory
      if (memoryDelta > 0) {
        this.#gcPressure = memoryDelta / timeDelta // MB/s
      } else {
        this.#gcPressure *= 0.9 // Decay
      }
    }
    this.#lastGcCheckTime = now
    this.#lastGcMemory = currentMemory
  }
}
