import {definePreviewAddon} from 'storybook/internal/csf'

import addonAnnotations from './preview'

const start = () => definePreviewAddon(addonAnnotations)
export default start

// Public API for manual per-story usage (framework-agnostic)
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
  PerformanceMetricMetadata,
  PerformanceMetrics,
  PerformancePanelParameters,
  ReactMetrics,
  ScriptResourceAttribution,
} from './core/performance-types'
export {ADDON_ID, PANEL_ID, PERFORMANCE_METRIC_METADATA} from './core/performance-types'
export {withPerformanceMonitor} from './decorators/universal'
