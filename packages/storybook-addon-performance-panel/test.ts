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
 * @experimental
 * @module test
 */

import {type PerformanceReport} from './core/performance-report'
import {type PerformanceBudgets} from './core/performance-types'
import {
  getStoryMetricsSnapshot,
  getStoryPerformanceReport as getActiveStoryPerformanceReport,
  setHeadlessCollection,
  type StoryMetricsSnapshot,
} from './core/preview-core'

/**
 * Enable headless performance collection across stories even when the panel is closed.
 *
 * @experimental
 */
export function enableHeadlessCollection(): void {
  setHeadlessCollection(true)
}

/**
 * Disable headless performance collection across stories.
 *
 * @experimental
 */
export function disableHeadlessCollection(): void {
  setHeadlessCollection(false)
}

/**
 * Compute the raw metrics and React profiler snapshot for the active story.
 *
 * @experimental
 */
export function getStoryMetrics(): StoryMetricsSnapshot | null {
  return getStoryMetricsSnapshot()
}

/**
 * Evaluate a structured `PerformanceReport` for the active story.
 *
 * @experimental
 */
export function getStoryPerformanceReport(options?: {budgets?: PerformanceBudgets}): PerformanceReport | null {
  return getActiveStoryPerformanceReport(options)
}

export type {
  EvaluatePerformanceReportOptions,
  PerformanceFinding,
  PerformanceMeasurementInfo,
  PerformanceReport,
  PerformanceReportDetail,
  PerformanceReportMetrics,
  PerformanceReportSummary,
  PerformanceSummaryMetrics,
  ReactSummaryMetrics,
} from './core/performance-report'
export {
  evaluatePerformanceReport,
  formatPerformanceFindings,
  summarizePerformanceReport,
} from './core/performance-report'
export type {
  PerformanceBudgetMetricKey,
  PerformanceBudgetOverride,
  PerformanceBudgets,
  PerformanceMetrics,
  ReactMetrics,
} from './core/performance-types'
export type {StoryMetricsSnapshot} from './core/preview-core'
