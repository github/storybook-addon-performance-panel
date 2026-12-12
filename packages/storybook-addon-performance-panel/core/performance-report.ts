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
  type PerformanceBudgetMetricKey,
  type PerformanceBudgetOverride,
  type PerformanceBudgets,
  type PerformanceMetrics,
  type ReactMetrics,
  THRESHOLDS,
} from './performance-types'

// ============================================================================
// Public Report Types
// ============================================================================

/** Performance metrics payload with sparkline time-series arrays omitted for compactness. */
export type PerformanceReportMetrics = Omit<PerformanceMetrics, 'fpsHistory' | 'frameTimeHistory' | 'memoryHistory'>

/** Report detail level controlling whether bulky attribution payloads are included. */
export type PerformanceReportDetail = 'full' | 'summary'

/** Performance metrics payload with bulky per-event attribution arrays/details omitted. */
export type PerformanceSummaryMetrics = Omit<
  PerformanceReportMetrics,
  | 'lastInteraction'
  | 'slowestInteraction'
  | 'interactionsByType'
  | 'lastLoaf'
  | 'worstLoaf'
  | 'layoutShiftAttribution'
  | 'scriptResources'
  | 'elementTimings'
>

/** React profiler metrics payload with per-commit lag history omitted. */
export type ReactSummaryMetrics = Omit<ReactMetrics, 'commitLagHistory'>

/**
 * A single threshold violation detected during report evaluation.
 *
 * @experimental
 */
export interface PerformanceFinding {
  metric: keyof PerformanceReportMetrics | keyof ReactMetrics
  label: string
  value: number
  unit: MetricUnit
  status: 'warning' | 'error'
  threshold: number
  profilerId?: string
}

/**
 * Data-quality and collection context for an evaluated performance report.
 *
 * @experimental
 */
export interface PerformanceMeasurementInfo {
  collecting: boolean
  observedFrames: number
  windowMs: number
  frameBudget: number
}

/**
 * Structured, LLM/MCP-friendly performance evaluation report for a story.
 *
 * @experimental
 */
export interface PerformanceReport {
  version: 2
  storyId: string
  status: 'passed' | 'warning' | 'failed' | 'insufficient-data'
  measurement: PerformanceMeasurementInfo
  metrics: PerformanceReportMetrics
  profilers: Record<string, ReactMetrics>
  findings: PerformanceFinding[]
}

/**
 * Compact performance evaluation report omitting detailed attribution arrays and commit lag history.
 *
 * @experimental
 */
export interface PerformanceReportSummary {
  version: 2
  detail: 'summary'
  storyId: string
  status: PerformanceReport['status']
  measurement: PerformanceMeasurementInfo
  metrics: PerformanceSummaryMetrics
  profilers: Record<string, ReactSummaryMetrics>
  findings: PerformanceFinding[]
}

/**
 * Optional collection metadata and budget overrides passed to `evaluatePerformanceReport`.
 *
 * @experimental
 */
export interface EvaluatePerformanceReportOptions {
  collecting?: boolean
  windowMs?: number
  budgets?: PerformanceBudgets
}

// ============================================================================
// Threshold Check Tables
// ============================================================================

type ThresholdResolver = number | ((frameBudget: number) => number)

interface MetricThresholdCheck<TKey extends PerformanceBudgetMetricKey> {
  metric: TKey
  label: string
  good: ThresholdResolver
  warning: ThresholdResolver
  higherIsBetter?: boolean
}

type NumericReactMetricKey = Extract<keyof ReactMetrics, PerformanceBudgetMetricKey>

/** Budgetable browser metrics; React keys that also appear on `PerformanceMetrics` are checked per profiler. */
type NumericBrowserMetricKey = Exclude<
  Extract<
    {
      [K in keyof PerformanceReportMetrics]: PerformanceReportMetrics[K] extends number | null ? K : never
    }[keyof PerformanceReportMetrics],
    PerformanceBudgetMetricKey
  >,
  NumericReactMetricKey
>

interface ReactMetricThresholdCheck extends MetricThresholdCheck<NumericReactMetricKey> {
  unit: MetricUnit
}

interface BrowserMetricThresholdCheck extends MetricThresholdCheck<NumericBrowserMetricKey> {
  /** Report field evaluated instead of `metric` when the budget key is backed by a different, non-decaying value. */
  valueMetric?: 'peakFrameTime'
}

function roundToTwoDecimals(value: number): number {
  return Math.round(value * 100) / 100
}

function resolveThreshold(threshold: ThresholdResolver, frameBudget: number): number {
  return typeof threshold === 'function' ? threshold(frameBudget) : threshold
}

function resolveBudgetBounds(
  defaultGood: number,
  defaultWarning: number,
  override: number | PerformanceBudgetOverride | undefined,
  higherIsBetter = false,
): {good: number; warning: number} {
  if (override === undefined) {
    return {good: defaultGood, warning: defaultWarning}
  }
  if (typeof override === 'number') {
    return {good: override, warning: override}
  }
  if (higherIsBetter) {
    if (override.warning !== undefined && override.error === undefined) {
      return {
        good: override.warning,
        warning: override.warning < defaultWarning ? Number.NEGATIVE_INFINITY : defaultWarning,
      }
    }
    const good =
      override.warning ?? (override.error !== undefined ? Math.max(defaultGood, override.error) : defaultGood)
    const warning = override.error ?? Math.min(defaultWarning, good)
    return {good, warning: Math.min(good, warning)}
  }
  if (override.warning !== undefined && override.error === undefined) {
    return {
      good: override.warning,
      warning: override.warning > defaultWarning ? Number.POSITIVE_INFINITY : defaultWarning,
    }
  }
  const warning = override.error ?? defaultWarning
  const good = override.warning ?? Math.min(defaultGood, warning)
  return {good: Math.min(good, warning), warning}
}

const frameBudgetGoodThreshold = (frameBudget: number): number => roundToTwoDecimals(frameBudget * 2)
const frameBudgetWarningThreshold = (frameBudget: number): number => roundToTwoDecimals(frameBudget * 4)

const BROWSER_METRIC_CHECKS: readonly BrowserMetricThresholdCheck[] = [
  {
    metric: 'fps',
    label: 'FPS',
    good: THRESHOLDS.FPS_GOOD,
    warning: THRESHOLDS.FPS_WARNING,
    higherIsBetter: true,
  },
  {
    metric: 'maxFrameTime',
    // The panel's maxFrameTime decays within ~70 frames, which would let a report taken later pass a real violation.
    valueMetric: 'peakFrameTime',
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

type UnmeasurablePredicate = (metrics: PerformanceReportMetrics) => boolean

/**
 * Availability rule for every budgetable browser metric. An explicit budget on a metric whose predicate
 * returns true must not silently pass, because the collector could not have observed a violation.
 * `null` means the metric is always measurable once frames are observed. Typed as a full record so adding a
 * budgetable metric forces an availability decision at compile time.
 */
const UNMEASURABLE_METRIC_CHECKS: Record<NumericBrowserMetricKey, UnmeasurablePredicate | null> = {
  // Derived from requestAnimationFrame intervals; no observed frames is already reported as insufficient data.
  fps: null,
  maxFrameTime: null,
  inferredDroppedFrames: null,
  // Event Timing is required, and INP is only defined once an interaction has been observed.
  inpMs: metrics => !metrics.eventTimingSupported || metrics.interactionCount === 0,
  firstInputDelay: metrics => !metrics.eventTimingSupported || metrics.firstInputDelay === null,
  longTasks: metrics => !metrics.longTaskSupported,
  totalBlockingTime: metrics => !metrics.longTaskSupported,
  loafCount: metrics => !metrics.loafSupported,
  totalLoafBlockingDuration: metrics => !metrics.loafSupported,
  layoutShiftScore: metrics => !metrics.layoutShiftSupported,
  // Mutation sampling only runs against an observed container; domElements stays null until one is counted.
  domMutationsPerSecond: metrics => metrics.domElements === null,
  memoryDeltaMB: metrics => metrics.memoryDeltaMB === null,
  domElements: metrics => metrics.domElements === null,
  // Resource Timing is universally available and zero scripts is a valid measurement.
  scriptResourceLoadTime: null,
  layerPromotionCandidates: metrics => metrics.layerPromotionCandidates === null,
}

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
 *
 * @experimental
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
  const hasDomElements = metrics.domElements !== null && metrics.domElements > 0
  const collecting = options?.collecting ?? (observedFrames > 0 || hasDomElements)
  const hasInsufficientBrowserData = !collecting || observedFrames === 0
  const windowMs = options?.windowMs ?? 0
  const budgets = options?.budgets
  let hasUnmeasurableBudget = false

  for (const check of BROWSER_METRIC_CHECKS) {
    if (budgets?.[check.metric] !== undefined && UNMEASURABLE_METRIC_CHECKS[check.metric]?.(reportMetrics)) {
      hasUnmeasurableBudget = true
      continue
    }

    const value = reportMetrics[check.valueMetric ?? check.metric]
    if (value === null || (check.metric === 'fps' ? value < 0 || (value === 0 && observedFrames === 0) : value <= 0)) {
      continue
    }

    const defaultGood = resolveThreshold(check.good, frameBudget)
    const defaultWarning = resolveThreshold(check.warning, frameBudget)
    const {good, warning} = resolveBudgetBounds(
      defaultGood,
      defaultWarning,
      budgets?.[check.metric],
      check.higherIsBetter,
    )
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

  // Without profiler data (universal entry or a non-profiling React build) React budgets are never evaluated.
  const hasReactBudget = REACT_METRIC_CHECKS.some(check => budgets?.[check.metric] !== undefined)
  if (hasReactBudget && Object.keys(profilers).length === 0) {
    hasUnmeasurableBudget = true
  }

  for (const [profilerId, reactMetrics] of Object.entries(profilers)) {
    for (const check of REACT_METRIC_CHECKS) {
      const value = reactMetrics[check.metric]
      if (typeof value !== 'number' || value <= 0) continue

      const defaultGood = resolveThreshold(check.good, frameBudget)
      const defaultWarning = resolveThreshold(check.warning, frameBudget)
      const {good, warning} = resolveBudgetBounds(
        defaultGood,
        defaultWarning,
        budgets?.[check.metric],
        check.higherIsBetter,
      )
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
      : hasInsufficientBrowserData || hasUnmeasurableBudget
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
 * Produce a compact summary of a `PerformanceReport` by omitting bulky
 * attribution details and per-commit lag histories without mutating the input.
 *
 * @experimental
 */
export function summarizePerformanceReport(report: PerformanceReport): PerformanceReportSummary {
  const summaryMetrics: Partial<PerformanceReportMetrics> = {...report.metrics}
  delete summaryMetrics.lastInteraction
  delete summaryMetrics.slowestInteraction
  delete summaryMetrics.interactionsByType
  delete summaryMetrics.lastLoaf
  delete summaryMetrics.worstLoaf
  delete summaryMetrics.layoutShiftAttribution
  delete summaryMetrics.scriptResources
  delete summaryMetrics.elementTimings

  const profilers: Record<string, ReactSummaryMetrics> = {}
  for (const [profilerId, reactMetrics] of Object.entries(report.profilers)) {
    const summaryReactMetrics: Partial<ReactMetrics> = {...reactMetrics}
    delete summaryReactMetrics.commitLagHistory
    profilers[profilerId] = summaryReactMetrics as ReactSummaryMetrics
  }

  return {
    version: report.version,
    detail: 'summary',
    storyId: report.storyId,
    status: report.status,
    measurement: {...report.measurement},
    metrics: summaryMetrics as PerformanceSummaryMetrics,
    profilers,
    findings: report.findings.map(finding => ({...finding})),
  }
}

/**
 * Format a concise summary of performance findings suitable for assertion or
 * `Error` messages when `failOnError: true`.
 *
 * @experimental
 */
export function formatPerformanceFindings(report: PerformanceReport): string {
  if (report.status === 'insufficient-data') {
    const reason =
      report.measurement.collecting && report.measurement.observedFrames > 0
        ? 'a budgeted metric could not be measured'
        : 'collectors were not running'
    return `Performance data unavailable for ${report.storyId}: ${reason}.`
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
