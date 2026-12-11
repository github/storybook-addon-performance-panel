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

  it('returns insufficient-data when collectors were not running and no frames or profilers were observed', () => {
    const defaultReport = evaluatePerformanceReport('story--default', DEFAULT_METRICS)
    expect(defaultReport.version).toBe(2)
    expect(defaultReport.storyId).toBe('story--default')
    expect(defaultReport.status).toBe('insufficient-data')
    expect(defaultReport.findings).toEqual([])
    expect(defaultReport.profilers).toEqual({})
    expect(defaultReport.measurement).toEqual({
      collecting: false,
      observedFrames: 0,
      windowMs: 0,
      frameBudget: THRESHOLDS.FRAME_TIME_TARGET,
    })

    const explicitIdle = evaluatePerformanceReport(
      'story--idle',
      makeMetrics({fps: 60, observedFrameIntervals: 0}),
      {},
      {collecting: false, windowMs: 0},
    )
    expect(explicitIdle.status).toBe('insufficient-data')
    expect(explicitIdle.measurement.collecting).toBe(false)
    expect(explicitIdle.measurement.observedFrames).toBe(0)
  })

  it('returns version 2, passed status, measurement info, and empty findings for steady 60Hz and healthy metrics', () => {
    const steady60HzReport = evaluatePerformanceReport(
      'story--steady-60hz',
      makeMetrics({
        fps: 60,
        frameTime: 16.7,
        maxFrameTime: 16.8,
        frameBudget: 16.67,
        observedFrameIntervals: 60,
      }),
      {},
      {collecting: true, windowMs: 1000},
    )
    expect(steady60HzReport.status).toBe('passed')
    expect(steady60HzReport.findings).toEqual([])
    expect(steady60HzReport.measurement).toEqual({
      collecting: true,
      observedFrames: 60,
      windowMs: 1000,
      frameBudget: 16.67,
    })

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
        maxFrameTime: 16.8,
        observedFrameIntervals: 30,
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
    expect(healthyReport.measurement).toEqual({
      collecting: true,
      observedFrames: 30,
      windowMs: 0,
      frameBudget: THRESHOLDS.FRAME_TIME_TARGET,
    })
  })

  it('scales maxFrameTime and maxCommitLag thresholds dynamically from frameBudget', () => {
    // 60Hz default (frameBudget = 16.67 -> good = 33.34, warning = 66.68)
    const warn60Hz = evaluatePerformanceReport(
      'story--60hz-warn',
      makeMetrics({
        fps: 60,
        maxFrameTime: 40,
        observedFrameIntervals: 30,
      }),
    )
    expect(warn60Hz.status).toBe('warning')
    expect(warn60Hz.findings).toEqual([
      expect.objectContaining({
        metric: 'maxFrameTime',
        value: 40,
        status: 'warning',
        threshold: 33.34,
      }),
    ])

    const fail60Hz = evaluatePerformanceReport(
      'story--60hz-fail',
      makeMetrics({
        fps: 60,
        maxFrameTime: 70,
        observedFrameIntervals: 30,
      }),
    )
    expect(fail60Hz.status).toBe('failed')
    expect(fail60Hz.findings).toEqual([
      expect.objectContaining({
        metric: 'maxFrameTime',
        value: 70,
        status: 'error',
        threshold: 66.68,
      }),
    ])

    // 120Hz display (frameBudget = 8.33 -> good = 16.66, warning = 33.32)
    const warn120Hz = evaluatePerformanceReport(
      'story--120hz-warn',
      makeMetrics({
        fps: 120,
        frameBudget: 8.33,
        maxFrameTime: 20,
        observedFrameIntervals: 60,
      }),
      {
        'Story(story--120hz-warn)': makeReactMetrics({
          maxCommitLag: 40,
        }),
      },
    )
    expect(warn120Hz.measurement.frameBudget).toBe(8.33)
    expect(warn120Hz.status).toBe('failed')
    expect(warn120Hz.findings).toEqual([
      expect.objectContaining({
        metric: 'maxCommitLag',
        value: 40,
        status: 'error',
        threshold: 33.32,
        profilerId: 'Story(story--120hz-warn)',
      }),
      expect.objectContaining({
        metric: 'maxFrameTime',
        value: 20,
        status: 'warning',
        threshold: 16.66,
      }),
    ])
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
        maxCommitLag: 40,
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
          threshold: THRESHOLDS.REACT_RENDER_COUNT_WARNING,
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
          value: 40,
          unit: 'milliseconds',
          status: 'warning',
          threshold: 33.34,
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
        maxCommitLag: 75,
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
          threshold: THRESHOLDS.REACT_RENDER_COUNT_DANGER,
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
          value: 75,
          unit: 'milliseconds',
          status: 'error',
          threshold: 66.68,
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

    const passedReport = evaluatePerformanceReport('story--passed', makeMetrics({fps: 60, observedFrameIntervals: 10}))
    expect(passedReport.status).toBe('passed')
  })
})

describe('formatPerformanceFindings', () => {
  it('formats an insufficient-data report clearly', () => {
    const report = evaluatePerformanceReport('components-button--primary', DEFAULT_METRICS)
    expect(formatPerformanceFindings(report)).toBe(
      'Performance data unavailable for components-button--primary: collectors were not running.',
    )
  })

  it('formats a passing report cleanly', () => {
    const report = evaluatePerformanceReport(
      'components-button--primary',
      makeMetrics({fps: 60, observedFrameIntervals: 10}),
    )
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
