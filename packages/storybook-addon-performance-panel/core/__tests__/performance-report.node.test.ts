import {describe, expect, it} from 'vitest'

import {evaluatePerformanceReport, formatPerformanceFindings} from '../performance-report'
import {DEFAULT_METRICS, type PerformanceMetrics, type ReactMetrics, THRESHOLDS} from '../performance-types'

function makeMetrics(overrides: Partial<PerformanceMetrics> = {}): PerformanceMetrics {
  return {
    ...DEFAULT_METRICS,
    ...overrides,
  }
}

function makeReactMetrics(overrides: Partial<ReactMetrics> = {}): ReactMetrics {
  return {
    reactRenderCount: 0,
    reactMountCount: 0,
    reactMountDuration: 0,
    reactPostMountUpdateCount: 0,
    reactPostMountMaxDuration: 0,
    nestedUpdateCount: 0,
    slowReactUpdates: 0,
    reactUpdateDurations: [],
    totalBaseDuration: 0,
    maxCommitLag: 0,
    commitLagHistory: [],
    memoizationEfficiency: 1,
    totalActualDuration: 0,
    ...overrides,
  }
}

describe('evaluatePerformanceReport', () => {
  it('strips sparkline history arrays while preserving real metrics and not mutating input', () => {
    const input = makeMetrics({
      fps: 60,
      avgInputDelay: 12,
      avgProcessingTime: 8,
      avgPresentationDelay: 15,
      fpsHistory: [60, 59, 60],
      frameTimeHistory: [16.6, 16.8, 16.5],
      memoryHistory: [42, 43, 44],
    })

    const report = evaluatePerformanceReport('components-button--primary', input)

    expect('fpsHistory' in report.metrics).toBe(false)
    expect('frameTimeHistory' in report.metrics).toBe(false)
    expect('memoryHistory' in report.metrics).toBe(false)

    expect(report.metrics.fps).toBe(60)
    expect(report.metrics.avgInputDelay).toBe(12)
    expect(report.metrics.avgProcessingTime).toBe(8)
    expect(report.metrics.avgPresentationDelay).toBe(15)

    // Original input must remain untouched
    expect(input.fpsHistory).toEqual([60, 59, 60])
    expect(input.frameTimeHistory).toEqual([16.6, 16.8, 16.5])
    expect(input.memoryHistory).toEqual([42, 43, 44])
  })

  it('returns version 2, passed status, and empty findings for default and healthy metrics', () => {
    const defaultReport = evaluatePerformanceReport('story--default', DEFAULT_METRICS)
    expect(defaultReport.version).toBe(2)
    expect(defaultReport.storyId).toBe('story--default')
    expect(defaultReport.status).toBe('passed')
    expect(defaultReport.findings).toEqual([])
    expect(defaultReport.profilers).toEqual({})

    const healthyProfilers = {
      'Story(story--healthy)': makeReactMetrics({
        reactRenderCount: 5,
        reactMountCount: 1,
        reactPostMountMaxDuration: 6,
        slowReactUpdates: 0,
        maxCommitLag: 10,
      }),
    }
    const healthyReport = evaluatePerformanceReport(
      'story--healthy',
      makeMetrics({
        fps: 60,
        maxFrameTime: 16,
        inpMs: 120,
        longTasks: 0,
        layoutShiftScore: 0.05,
        domElements: 400,
      }),
      healthyProfilers,
    )

    expect(healthyReport.version).toBe(2)
    expect(healthyReport.status).toBe('passed')
    expect(healthyReport.findings).toEqual([])
    expect(healthyReport.profilers).toEqual(healthyProfilers)
  })

  it('flags warning and error findings for fps as a higher-is-better metric', () => {
    const warningReport = evaluatePerformanceReport('story--fps-warn', makeMetrics({fps: 45}))
    expect(warningReport.status).toBe('warning')
    expect(warningReport.findings).toEqual([
      {
        metric: 'fps',
        label: 'FPS',
        value: 45,
        unit: 'frames-per-second',
        status: 'warning',
        threshold: THRESHOLDS.FPS_GOOD,
      },
    ])

    const errorReport = evaluatePerformanceReport('story--fps-error', makeMetrics({fps: 20}))
    expect(errorReport.status).toBe('failed')
    expect(errorReport.findings).toEqual([
      {
        metric: 'fps',
        label: 'FPS',
        value: 20,
        unit: 'frames-per-second',
        status: 'error',
        threshold: THRESHOLDS.FPS_WARNING,
      },
    ])
  })

  it('flags warning and error findings for browser metrics (inpMs, longTasks, layoutShiftScore)', () => {
    const warningReport = evaluatePerformanceReport(
      'story--browser-warn',
      makeMetrics({
        inpMs: 350,
        longTasks: 3,
        layoutShiftScore: 0.15,
      }),
    )

    expect(warningReport.status).toBe('warning')
    expect(warningReport.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          metric: 'inpMs',
          value: 350,
          unit: 'milliseconds',
          status: 'warning',
          threshold: THRESHOLDS.INP_GOOD,
        }),
        expect.objectContaining({
          metric: 'longTasks',
          value: 3,
          unit: 'count',
          status: 'warning',
          threshold: 0,
        }),
        expect.objectContaining({
          metric: 'layoutShiftScore',
          value: 0.15,
          unit: 'score',
          status: 'warning',
          threshold: THRESHOLDS.CLS_GOOD,
        }),
      ]),
    )
    expect(warningReport.findings).toHaveLength(3)

    const errorReport = evaluatePerformanceReport(
      'story--browser-error',
      makeMetrics({
        inpMs: 650,
        longTasks: 8,
        layoutShiftScore: 0.4,
      }),
    )

    expect(errorReport.status).toBe('failed')
    expect(errorReport.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          metric: 'inpMs',
          value: 650,
          unit: 'milliseconds',
          status: 'error',
          threshold: THRESHOLDS.INP_WARNING,
        }),
        expect.objectContaining({
          metric: 'longTasks',
          value: 8,
          unit: 'count',
          status: 'error',
          threshold: THRESHOLDS.LONG_TASKS_WARNING,
        }),
        expect.objectContaining({
          metric: 'layoutShiftScore',
          value: 0.4,
          unit: 'score',
          status: 'error',
          threshold: THRESHOLDS.CLS_WARNING,
        }),
      ]),
    )
    expect(errorReport.findings).toHaveLength(3)
  })

  it('flags warning and error findings for React profiler metrics with profilerId', () => {
    const warningReport = evaluatePerformanceReport('story--react-warn', DEFAULT_METRICS, {
      'Story(story--react-warn)': makeReactMetrics({
        reactPostMountMaxDuration: 12,
        reactRenderCount: 30,
        slowReactUpdates: 2,
        maxCommitLag: 20,
      }),
    })

    expect(warningReport.status).toBe('warning')
    expect(warningReport.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          metric: 'reactPostMountMaxDuration',
          value: 12,
          unit: 'milliseconds',
          status: 'warning',
          threshold: THRESHOLDS.REACT_RENDER_GOOD,
          profilerId: 'Story(story--react-warn)',
        }),
        expect.objectContaining({
          metric: 'reactRenderCount',
          value: 30,
          unit: 'count',
          status: 'warning',
          threshold: 20,
          profilerId: 'Story(story--react-warn)',
        }),
        expect.objectContaining({
          metric: 'slowReactUpdates',
          value: 2,
          unit: 'count',
          status: 'warning',
          threshold: 0,
          profilerId: 'Story(story--react-warn)',
        }),
        expect.objectContaining({
          metric: 'maxCommitLag',
          value: 20,
          unit: 'milliseconds',
          status: 'warning',
          threshold: THRESHOLDS.FRAME_TIME_TARGET,
          profilerId: 'Story(story--react-warn)',
        }),
      ]),
    )
    expect(warningReport.findings).toHaveLength(4)

    const errorReport = evaluatePerformanceReport('story--react-error', DEFAULT_METRICS, {
      'Story(story--react-error)': makeReactMetrics({
        reactPostMountMaxDuration: 24,
        reactRenderCount: 60,
        slowReactUpdates: 5,
        maxCommitLag: 45,
      }),
    })

    expect(errorReport.status).toBe('failed')
    expect(errorReport.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          metric: 'reactPostMountMaxDuration',
          value: 24,
          unit: 'milliseconds',
          status: 'error',
          threshold: THRESHOLDS.REACT_RENDER_WARNING,
          profilerId: 'Story(story--react-error)',
        }),
        expect.objectContaining({
          metric: 'reactRenderCount',
          value: 60,
          unit: 'count',
          status: 'error',
          threshold: 50,
          profilerId: 'Story(story--react-error)',
        }),
        expect.objectContaining({
          metric: 'slowReactUpdates',
          value: 5,
          unit: 'count',
          status: 'error',
          threshold: THRESHOLDS.SLOW_UPDATES_WARNING,
          profilerId: 'Story(story--react-error)',
        }),
        expect.objectContaining({
          metric: 'maxCommitLag',
          value: 45,
          unit: 'milliseconds',
          status: 'error',
          threshold: THRESHOLDS.FRAME_TIME_WARNING,
          profilerId: 'Story(story--react-error)',
        }),
      ]),
    )
    expect(errorReport.findings).toHaveLength(4)
  })

  it('sorts error findings ahead of warning findings and derives overall status (failed > warning > passed)', () => {
    const mixedReport = evaluatePerformanceReport(
      'story--mixed',
      makeMetrics({
        inpMs: 300, // browser warning (evaluated first)
        layoutShiftScore: 0.3, // browser error
      }),
      {
        Sidebar: makeReactMetrics({
          reactRenderCount: 25, // react warning
          reactPostMountMaxDuration: 25, // react error (evaluated later)
        }),
      },
    )

    expect(mixedReport.status).toBe('failed')
    expect(mixedReport.findings.map(finding => finding.status)).toEqual(['error', 'error', 'warning', 'warning'])
    expect(mixedReport.findings.slice(0, 2).map(finding => finding.metric)).toEqual([
      'layoutShiftScore',
      'reactPostMountMaxDuration',
    ])
    expect(mixedReport.findings.slice(2).map(finding => finding.metric)).toEqual(['inpMs', 'reactRenderCount'])

    const warningOnlyReport = evaluatePerformanceReport('story--warn-only', makeMetrics({inpMs: 300}))
    expect(warningOnlyReport.status).toBe('warning')

    const passedReport = evaluatePerformanceReport('story--passed', makeMetrics({fps: 60}))
    expect(passedReport.status).toBe('passed')
  })
})

describe('formatPerformanceFindings', () => {
  it('formats a passing report cleanly', () => {
    const report = evaluatePerformanceReport('components-button--primary', DEFAULT_METRICS)
    expect(formatPerformanceFindings(report)).toBe('Performance check passed for components-button--primary.')
  })

  it('formats failing reports with severity, profilerId scoping, values, units, and thresholds', () => {
    const report = evaluatePerformanceReport(
      'components-table--virtualized',
      makeMetrics({
        inpMs: 350,
      }),
      {
        'Story(components-table--virtualized)': makeReactMetrics({
          reactPostMountMaxDuration: 28,
        }),
      },
    )

    const formatted = formatPerformanceFindings(report)

    expect(formatted).toBe(
      [
        'Performance budget exceeded for components-table--virtualized:',
        '- [ERROR] Max React Update Duration [Story(components-table--virtualized)]: 28 (milliseconds, threshold: 16)',
        '- [WARNING] Interaction to Next Paint (INP): 350 (milliseconds, threshold: 200)',
      ].join('\n'),
    )
  })
})
