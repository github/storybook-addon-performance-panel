/**
 * @fileoverview Headless Testing Entry Point for Performance Monitor Addon
 *
 * Provides utilities for collecting and evaluating story performance metrics
 * in headless test runners (Vitest Browser Mode, Playwright, CI) without
 * requiring the Storybook manager panel UI to be open.
 *
 * @example
 * import {
 *   enableHeadlessCollection,
 *   disableHeadlessCollection,
 *   getStoryPerformanceReport,
 * } from '@github-ui/storybook-addon-performance-panel/test'
 *
 * @module test
 */

import {type PerformanceReport} from './core/performance-report'
import {
  getStoryMetricsSnapshot,
  getStoryPerformanceReport as getActiveStoryPerformanceReport,
  setHeadlessCollection,
  type StoryMetricsSnapshot,
} from './core/preview-core'

/** Enable headless performance collection across stories even when the panel is closed. */
export function enableHeadlessCollection(): void {
  setHeadlessCollection(true)
}

/** Disable headless performance collection across stories. */
export function disableHeadlessCollection(): void {
  setHeadlessCollection(false)
}

/** Compute the raw metrics and React profiler snapshot for the active story. */
export function getStoryMetrics(): StoryMetricsSnapshot | null {
  return getStoryMetricsSnapshot()
}

/** Evaluate a structured `PerformanceReport` for the active story. */
export function getStoryPerformanceReport(): PerformanceReport | null {
  return getActiveStoryPerformanceReport()
}

export type {
  PerformanceFinding,
  PerformanceMeasurementInfo,
  PerformanceReport,
  PerformanceReportMetrics,
} from './core/performance-report'
export {evaluatePerformanceReport, formatPerformanceFindings} from './core/performance-report'
export type {PerformanceMetrics, ReactMetrics} from './core/performance-types'
export type {StoryMetricsSnapshot} from './core/preview-core'
