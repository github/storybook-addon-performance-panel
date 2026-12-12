import {definePreviewAddon} from 'storybook/internal/csf'

import type {PerformancePanelTypes} from './core/performance-types'
import addonAnnotations from './preview'

const start = () => definePreviewAddon<PerformancePanelTypes>(addonAnnotations)
export default start

// Public API for manual per-story usage (framework-agnostic)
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
  AttributionRect,
  ElementTimingAttribution,
  InteractionInfo,
  LayoutShiftAttribution,
  LayoutShiftSourceAttribution,
  LoAFDetails,
  LoAFScriptAttribution,
  MetricProvenance,
  MetricQuality,
  MetricUnit,
  PerformanceBudgetMetricKey,
  PerformanceBudgetOverride,
  PerformanceBudgets,
  PerformanceMetricMetadata,
  PerformanceMetrics,
  PerformancePanelParameters,
  PerformancePanelTypes,
  ReactMetrics,
  ScriptResourceAttribution,
} from './core/performance-types'
export {ADDON_ID, PANEL_ID, PERFORMANCE_METRIC_METADATA} from './core/performance-types'
export type {StorybookPerformanceBridge, StoryMetricsSnapshot} from './core/preview-core'
export {withPerformanceMonitor} from './decorators/universal'
