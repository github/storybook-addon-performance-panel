/**
 * @fileoverview Pure Performance Report Evaluation
 *
 * Evaluates raw performance metrics and React profiler snapshots into a
 * compact, structured, LLM/MCP-friendly `PerformanceReport` using the
 * shared `THRESHOLDS` and `PERFORMANCE_METRIC_METADATA` definitions.
 *
 * Pure module with zero Storybook or DOM dependencies.
 *
 * @module performance-report
 */

import {
  getStatusVariant,
  type MetricUnit,
  PERFORMANCE_METRIC_METADATA,
  type PerformanceMetrics,
  type ReactMetrics,
  THRESHOLDS,
} from './performance-types'

// ============================================================================
// Public Report Types
// ============================================================================

/** Performance metrics payload with sparkline time-series arrays omitted for compactness. */
export type PerformanceReportMetrics = Omit<PerformanceMetrics, 'fpsHistory' | 'frameTimeHistory' | 'memoryHistory'>

/** A single threshold violation detected during report evaluation. */
export interface PerformanceFinding {
  metric: keyof PerformanceReportMetrics | keyof ReactMetrics
  label: string
  value: number
  unit: MetricUnit
  status: 'warning' | 'error'
  threshold: number
  profilerId?: string
}

/** Data-quality and collection context for an evaluated performance report. */
export interface PerformanceMeasurementInfo {
  collecting: boolean
  observedFrames: number
  windowMs: number
  frameBudget: number
}

/** Structured, LLM/MCP-friendly performance evaluation report for a story. */
export interface PerformanceReport {
  version: 2
  storyId: string
  status: 'passed' | 'warning' | 'failed' | 'insufficient-data'
  measurement: PerformanceMeasurementInfo
  metrics: PerformanceReportMetrics
  profilers: Record<string, ReactMetrics>
  findings: PerformanceFinding[]
}

/** Optional collection metadata passed to `evaluatePerformanceReport`. */
export interface EvaluatePerformanceReportOptions {
  collecting?: boolean
  windowMs?: number
}

// ============================================================================
// Threshold Check Tables
// ============================================================================

type ThresholdResolver = number | ((frameBudget: number) => number)

interface MetricThresholdCheck<TKey extends string> {
  metric: TKey
  label: string
  good: ThresholdResolver
  warning: ThresholdResolver
  higherIsBetter?: boolean
}

interface ReactMetricThresholdCheck extends MetricThresholdCheck<keyof ReactMetrics> {
  unit: MetricUnit
}

type NumericBrowserMetricKey = {
  [K in keyof PerformanceReportMetrics]: PerformanceReportMetrics[K] extends number | null ? K : never
}[keyof PerformanceReportMetrics]

function roundToTwoDecimals(value: number): number {
  return Math.round(value * 100) / 100
}

function resolveThreshold(threshold: ThresholdResolver, frameBudget: number): number {
  return typeof threshold === 'function' ? threshold(frameBudget) : threshold
}

const frameBudgetGoodThreshold = (frameBudget: number): number => roundToTwoDecimals(frameBudget * 2)
const frameBudgetWarningThreshold = (frameBudget: number): number => roundToTwoDecimals(frameBudget * 4)

const BROWSER_METRIC_CHECKS: readonly MetricThresholdCheck<NumericBrowserMetricKey>[] = [
  {
    metric: 'fps',
    label: 'FPS',
    good: THRESHOLDS.FPS_GOOD,
    warning: THRESHOLDS.FPS_WARNING,
    higherIsBetter: true,
  },
  {
    metric: 'maxFrameTime',
    label: 'Max Frame Time',
    good: frameBudgetGoodThreshold,
    warning: frameBudgetWarningThreshold,
  },
  {
    metric: 'inferredDroppedFrames',
    label: 'Inferred Dropped Frames',
    good: 0,
    warning: THRESHOLDS.DROPPED_FRAMES_WARNING,
  },
  {
    metric: 'inpMs',
    label: 'Interaction to Next Paint (INP)',
    good: THRESHOLDS.INP_GOOD,
    warning: THRESHOLDS.INP_WARNING,
  },
  {
    metric: 'firstInputDelay',
    label: 'First Input Delay',
    good: THRESHOLDS.FID_GOOD,
    warning: THRESHOLDS.FID_WARNING,
  },
  {
    metric: 'longTasks',
    label: 'Long Tasks',
    good: 0,
    warning: THRESHOLDS.LONG_TASKS_WARNING,
  },
  {
    metric: 'totalBlockingTime',
    label: 'Total Blocking Time',
    good: THRESHOLDS.TBT_WARNING,
    warning: THRESHOLDS.TBT_DANGER,
  },
  {
    metric: 'loafCount',
    label: 'Long Animation Frames',
    good: THRESHOLDS.LOAF_COUNT_WARNING,
    warning: THRESHOLDS.LOAF_COUNT_DANGER,
  },
  {
    metric: 'totalLoafBlockingDuration',
    label: 'Total LoAF Blocking Duration',
    good: THRESHOLDS.LOAF_BLOCKING_WARNING,
    warning: THRESHOLDS.LOAF_BLOCKING_DANGER,
  },
  {
    metric: 'layoutShiftScore',
    label: 'Cumulative Layout Shift (CLS)',
    good: THRESHOLDS.CLS_GOOD,
    warning: THRESHOLDS.CLS_WARNING,
  },
  {
    metric: 'domMutationsPerSecond',
    label: 'DOM Mutations Rate',
    good: THRESHOLDS.DOM_MUTATIONS_PER_SECOND_WARNING,
    warning: THRESHOLDS.DOM_MUTATIONS_PER_SECOND_DANGER,
  },
  {
    metric: 'memoryDeltaMB',
    label: 'Memory Delta',
    good: THRESHOLDS.MEMORY_DELTA_WARNING,
    warning: THRESHOLDS.MEMORY_DELTA_DANGER,
  },
  {
    metric: 'domElements',
    label: 'DOM Elements',
    good: THRESHOLDS.DOM_ELEMENTS_WARNING,
    warning: THRESHOLDS.DOM_ELEMENTS_DANGER,
  },
  {
    metric: 'scriptResourceLoadTime',
    label: 'Script Resource Load Time',
    good: THRESHOLDS.SCRIPT_LOAD_TIME_WARNING,
    warning: THRESHOLDS.SCRIPT_LOAD_TIME_DANGER,
  },
  {
    metric: 'layerPromotionCandidates',
    label: 'Layer-Promotion Candidates',
    good: THRESHOLDS.LAYERS_WARNING,
    warning: THRESHOLDS.LAYERS_DANGER,
  },
]

const REACT_METRIC_CHECKS: readonly ReactMetricThresholdCheck[] = [
  {
    metric: 'reactPostMountMaxDuration',
    label: 'Max React Update Duration',
    good: THRESHOLDS.REACT_RENDER_GOOD,
    warning: THRESHOLDS.REACT_RENDER_WARNING,
    unit: 'milliseconds',
  },
  {
    metric: 'reactRenderCount',
    label: 'React Render Count',
    good: THRESHOLDS.REACT_RENDER_COUNT_WARNING,
    warning: THRESHOLDS.REACT_RENDER_COUNT_DANGER,
    unit: 'count',
  },
  {
    metric: 'slowReactUpdates',
    label: 'Slow React Updates',
    good: 0,
    warning: THRESHOLDS.SLOW_UPDATES_WARNING,
    unit: 'count',
  },
  {
    metric: 'maxCommitLag',
    label: 'Max Commit Lag',
    good: frameBudgetGoodThreshold,
    warning: frameBudgetWarningThreshold,
    unit: 'milliseconds',
  },
]

// ============================================================================
// Evaluation Helpers
// ============================================================================

function stripHistorySeries(metrics: PerformanceMetrics): PerformanceReportMetrics {
  const reportMetrics: Partial<PerformanceMetrics> = {...metrics}
  delete reportMetrics.fpsHistory
  delete reportMetrics.frameTimeHistory
  delete reportMetrics.memoryHistory
  return reportMetrics as PerformanceReportMetrics
}

const FINDING_SEVERITY_ORDER: Record<PerformanceFinding['status'], number> = {
  error: 0,
  warning: 1,
}

// ============================================================================
// Public API
// ============================================================================

/**
 * Evaluate raw performance metrics and optional React profiler snapshots into
 * a compact `PerformanceReport` with sorted warning/error findings.
 */
export function evaluatePerformanceReport(
  storyId: string,
  metrics: PerformanceMetrics,
  profilers: Record<string, ReactMetrics> = {},
  options?: EvaluatePerformanceReportOptions,
): PerformanceReport {
  const reportMetrics = stripHistorySeries(metrics)
  const findings: PerformanceFinding[] = []

  const frameBudget =
    metrics.frameBudget !== null && metrics.frameBudget > 0 ? metrics.frameBudget : THRESHOLDS.FRAME_TIME_TARGET
  const observedFrames = metrics.observedFrameIntervals
  const hasProfilers = Object.keys(profilers).length > 0
  const hasDomElements = metrics.domElements !== null && metrics.domElements > 0
  const collecting = options?.collecting ?? (observedFrames > 0 || hasDomElements || hasProfilers)
  const windowMs = options?.windowMs ?? 0

  for (const check of BROWSER_METRIC_CHECKS) {
    const value = reportMetrics[check.metric]
    if (value === null || value <= 0) continue

    const good = resolveThreshold(check.good, frameBudget)
    const warning = resolveThreshold(check.warning, frameBudget)
    const status = getStatusVariant(value, good, warning, check.higherIsBetter)
    if (status === 'warning' || status === 'error') {
      findings.push({
        metric: check.metric,
        label: check.label,
        value,
        unit: PERFORMANCE_METRIC_METADATA[check.metric].unit,
        status,
        threshold: status === 'error' ? warning : good,
      })
    }
  }

  for (const [profilerId, reactMetrics] of Object.entries(profilers)) {
    for (const check of REACT_METRIC_CHECKS) {
      const value = reactMetrics[check.metric]
      if (typeof value !== 'number' || value <= 0) continue

      const good = resolveThreshold(check.good, frameBudget)
      const warning = resolveThreshold(check.warning, frameBudget)
      const status = getStatusVariant(value, good, warning, check.higherIsBetter)
      if (status === 'warning' || status === 'error') {
        findings.push({
          metric: check.metric,
          label: check.label,
          value,
          unit: check.unit,
          status,
          threshold: status === 'error' ? warning : good,
          profilerId,
        })
      }
    }
  }

  findings.sort((a, b) => FINDING_SEVERITY_ORDER[a.status] - FINDING_SEVERITY_ORDER[b.status])

  const hasError = findings.some(f => f.status === 'error')
  const hasWarning = findings.some(f => f.status === 'warning')
  const status: PerformanceReport['status'] = hasError
    ? 'failed'
    : hasWarning
      ? 'warning'
      : !collecting && observedFrames === 0 && !hasProfilers
        ? 'insufficient-data'
        : 'passed'

  return {
    version: 2,
    storyId,
    status,
    measurement: {
      collecting,
      observedFrames,
      windowMs,
      frameBudget,
    },
    metrics: reportMetrics,
    profilers,
    findings,
  }
}

/**
 * Format a concise summary of performance findings suitable for assertion or
 * `Error` messages when `failOnError: true`.
 */
export function formatPerformanceFindings(report: PerformanceReport): string {
  if (report.status === 'insufficient-data') {
    return `Performance data unavailable for ${report.storyId}: collectors were not running.`
  }

  if (report.findings.length === 0) {
    return `Performance check passed for ${report.storyId}.`
  }

  const lines = report.findings.map(finding => {
    const scope = finding.profilerId ? ` [${finding.profilerId}]` : ''
    return `- [${finding.status.toUpperCase()}] ${finding.label}${scope}: ${String(finding.value)} (${finding.unit}, threshold: ${String(finding.threshold)})`
  })

  return `Performance budget exceeded for ${report.storyId}:\n${lines.join('\n')}`
}
