import {describe, expect, it} from 'vitest'

import {evaluatePerformanceReport, formatPerformanceFindings, summarizePerformanceReport} from '../performance-report'
import {
  DEFAULT_METRICS,
  type PerformanceBudgets,
  type PerformanceMetrics,
  type ReactMetrics,
  THRESHOLDS,
} from '../performance-types'

// interactionCount defaults to 1 so explicit INP budgets are measurable unless a test opts out.
function makeMetrics(overrides: Partial<PerformanceMetrics> = {}): PerformanceMetrics {
  return {
    ...DEFAULT_METRICS,
    interactionCount: 1,
    // The peak never decays below the decayed max, so default it to the max unless a test sets it explicitly.
    peakFrameTime: overrides.maxFrameTime ?? DEFAULT_METRICS.peakFrameTime,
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

  it('returns insufficient-data for idle React stories with profilers and for hidden tabs with zero observed frames', () => {
    const healthyProfilers = {
      'Story(story--idle-react)': makeReactMetrics({
        reactRenderCount: 2,
        reactMountCount: 1,
        reactPostMountMaxDuration: 4,
        slowReactUpdates: 0,
        maxCommitLag: 3,
      }),
    }

    const idleReactReport = evaluatePerformanceReport(
      'story--idle-react',
      makeMetrics({observedFrameIntervals: 0}),
      healthyProfilers,
      {collecting: false, windowMs: 0},
    )
    expect(idleReactReport.status).toBe('insufficient-data')
    expect(idleReactReport.measurement.collecting).toBe(false)
    expect(idleReactReport.measurement.observedFrames).toBe(0)

    const inferredIdleReactReport = evaluatePerformanceReport(
      'story--idle-react-inferred',
      makeMetrics({observedFrameIntervals: 0}),
      healthyProfilers,
    )
    expect(inferredIdleReactReport.status).toBe('insufficient-data')
    expect(inferredIdleReactReport.measurement.collecting).toBe(false)

    const hiddenTabReport = evaluatePerformanceReport(
      'story--hidden-tab',
      makeMetrics({observedFrameIntervals: 0, domElements: 120}),
      {},
      {collecting: true, windowMs: 500},
    )
    expect(hiddenTabReport.status).toBe('insufficient-data')
    expect(hiddenTabReport.measurement.collecting).toBe(true)
    expect(hiddenTabReport.measurement.observedFrames).toBe(0)

    // Actual React error findings must still surface even when browser collectors are idle
    const idleReactFailure = evaluatePerformanceReport(
      'story--idle-react-fail',
      makeMetrics({observedFrameIntervals: 0}),
      {
        'Story(story--idle-react-fail)': makeReactMetrics({
          reactPostMountMaxDuration: 25,
        }),
      },
      {collecting: false, windowMs: 0},
    )
    expect(idleReactFailure.status).toBe('failed')
    expect(idleReactFailure.findings).toEqual([
      expect.objectContaining({
        metric: 'reactPostMountMaxDuration',
        status: 'error',
      }),
    ])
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

  it('evaluates the non-decaying peak frame time against the maxFrameTime budget', () => {
    // A 100ms frame decays below 50ms after ~70 frames, so the panel's maxFrameTime no longer shows the violation.
    const report = evaluatePerformanceReport(
      'story--decayed-peak',
      makeMetrics({fps: 60, maxFrameTime: 45, peakFrameTime: 100, observedFrameIntervals: 80}),
      {},
      {budgets: {maxFrameTime: 50}},
    )

    expect(report.status).toBe('failed')
    expect(report.findings).toEqual([
      expect.objectContaining({metric: 'maxFrameTime', value: 100, status: 'error', threshold: 50}),
    ])
    expect(report.metrics.maxFrameTime).toBe(45)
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

  it('flags 0 FPS as an error when frames were observed during collection', () => {
    const zeroFpsReport = evaluatePerformanceReport(
      'story--fps-zero',
      makeMetrics({fps: 0, observedFrameIntervals: 5}),
      {},
      {collecting: true},
    )

    expect(zeroFpsReport.status).toBe('failed')
    expect(zeroFpsReport.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          metric: 'fps',
          value: 0,
          status: 'error',
          threshold: THRESHOLDS.FPS_WARNING,
        }),
      ]),
    )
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

  it('supports numeric budget overrides for lower-is-better, higher-is-better, frameBudget-scaled, and React metrics', () => {
    // inpMs: 100 -> 100 passes, 101 fails with threshold 100 (no warning band)
    const inpPass = evaluatePerformanceReport(
      'story--budget-inp-pass',
      makeMetrics({fps: 60, observedFrameIntervals: 10, inpMs: 100}),
      {},
      {budgets: {inpMs: 100}},
    )
    expect(inpPass.status).toBe('passed')
    expect(inpPass.findings).toEqual([])

    const inpFail = evaluatePerformanceReport(
      'story--budget-inp-fail',
      makeMetrics({fps: 60, observedFrameIntervals: 10, inpMs: 101}),
      {},
      {budgets: {inpMs: 100}},
    )
    expect(inpFail.status).toBe('failed')
    expect(inpFail.findings).toEqual([
      expect.objectContaining({metric: 'inpMs', value: 101, status: 'error', threshold: 100}),
    ])

    // fps: 45 (higher is better) -> 45 passes, 44 fails with threshold 45
    const fpsPass = evaluatePerformanceReport(
      'story--budget-fps-pass',
      makeMetrics({fps: 45, observedFrameIntervals: 10}),
      {},
      {budgets: {fps: 45}},
    )
    expect(fpsPass.status).toBe('passed')

    const fpsFail = evaluatePerformanceReport(
      'story--budget-fps-fail',
      makeMetrics({fps: 44, observedFrameIntervals: 10}),
      {},
      {budgets: {fps: 45}},
    )
    expect(fpsFail.status).toBe('failed')
    expect(fpsFail.findings).toEqual([
      expect.objectContaining({metric: 'fps', value: 44, status: 'error', threshold: 45}),
    ])

    // maxFrameTime: 100 overrides dynamic frameBudget * 2 / * 4 scaling
    const frameTimePass = evaluatePerformanceReport(
      'story--budget-frame-pass',
      makeMetrics({fps: 60, frameBudget: 16.67, maxFrameTime: 90, observedFrameIntervals: 10}),
      {},
      {budgets: {maxFrameTime: 100}},
    )
    expect(frameTimePass.status).toBe('passed')

    const frameTimeFail = evaluatePerformanceReport(
      'story--budget-frame-fail',
      makeMetrics({fps: 60, frameBudget: 16.67, maxFrameTime: 105, observedFrameIntervals: 10}),
      {},
      {budgets: {maxFrameTime: 100}},
    )
    expect(frameTimeFail.status).toBe('failed')
    expect(frameTimeFail.findings).toEqual([
      expect.objectContaining({metric: 'maxFrameTime', value: 105, status: 'error', threshold: 100}),
    ])

    // React metric override: reactRenderCount: 5
    const reactFail = evaluatePerformanceReport(
      'story--budget-react-fail',
      makeMetrics({fps: 60, observedFrameIntervals: 10}),
      {'Story(story--budget-react-fail)': makeReactMetrics({reactRenderCount: 6})},
      {budgets: {reactRenderCount: 5}},
    )
    expect(reactFail.status).toBe('failed')
    expect(reactFail.findings).toEqual([
      expect.objectContaining({
        metric: 'reactRenderCount',
        value: 6,
        status: 'error',
        threshold: 5,
        profilerId: 'Story(story--budget-react-fail)',
      }),
    ])
  })

  it('supports partial and full {warning, error} budget overrides', () => {
    // Full lower-is-better: {warning: 80, error: 150}
    const fullPass = evaluatePerformanceReport(
      'story--budget-full-pass',
      makeMetrics({fps: 60, observedFrameIntervals: 10, inpMs: 80}),
      {},
      {budgets: {inpMs: {warning: 80, error: 150}}},
    )
    expect(fullPass.status).toBe('passed')

    const fullWarn = evaluatePerformanceReport(
      'story--budget-full-warn',
      makeMetrics({fps: 60, observedFrameIntervals: 10, inpMs: 100}),
      {},
      {budgets: {inpMs: {warning: 80, error: 150}}},
    )
    expect(fullWarn.status).toBe('warning')
    expect(fullWarn.findings).toEqual([
      expect.objectContaining({metric: 'inpMs', value: 100, status: 'warning', threshold: 80}),
    ])

    const fullErr = evaluatePerformanceReport(
      'story--budget-full-err',
      makeMetrics({fps: 60, observedFrameIntervals: 10, inpMs: 160}),
      {},
      {budgets: {inpMs: {warning: 80, error: 150}}},
    )
    expect(fullErr.status).toBe('failed')
    expect(fullErr.findings).toEqual([
      expect.objectContaining({metric: 'inpMs', value: 160, status: 'error', threshold: 150}),
    ])

    // Partial error tighter than default good (default inpMs good=200, warning=500)
    const tighterPass = evaluatePerformanceReport(
      'story--budget-tighter-pass',
      makeMetrics({fps: 60, observedFrameIntervals: 10, inpMs: 100}),
      {},
      {budgets: {inpMs: {error: 100}}},
    )
    expect(tighterPass.status).toBe('passed')

    const tighterErr = evaluatePerformanceReport(
      'story--budget-tighter-err',
      makeMetrics({fps: 60, observedFrameIntervals: 10, inpMs: 101}),
      {},
      {budgets: {inpMs: {error: 100}}},
    )
    expect(tighterErr.status).toBe('failed')
    expect(tighterErr.findings).toEqual([
      expect.objectContaining({metric: 'inpMs', value: 101, status: 'error', threshold: 100}),
    ])

    // Partial error looser than default warning (good stays 200, warning moves to 800)
    const looserWarn = evaluatePerformanceReport(
      'story--budget-looser-warn',
      makeMetrics({fps: 60, observedFrameIntervals: 10, inpMs: 300}),
      {},
      {budgets: {inpMs: {error: 800}}},
    )
    expect(looserWarn.status).toBe('warning')
    expect(looserWarn.findings).toEqual([
      expect.objectContaining({metric: 'inpMs', value: 300, status: 'warning', threshold: 200}),
    ])

    const looserErr = evaluatePerformanceReport(
      'story--budget-looser-err',
      makeMetrics({fps: 60, observedFrameIntervals: 10, inpMs: 801}),
      {},
      {budgets: {inpMs: {error: 800}}},
    )
    expect(looserErr.status).toBe('failed')
    expect(looserErr.findings).toEqual([
      expect.objectContaining({metric: 'inpMs', value: 801, status: 'error', threshold: 800}),
    ])

    // Higher-is-better {warning: 50, error: 30} for fps
    const fpsPass = evaluatePerformanceReport(
      'story--budget-fps-obj-pass',
      makeMetrics({fps: 50, observedFrameIntervals: 10}),
      {},
      {budgets: {fps: {warning: 50, error: 30}}},
    )
    expect(fpsPass.status).toBe('passed')

    const fpsWarn = evaluatePerformanceReport(
      'story--budget-fps-obj-warn',
      makeMetrics({fps: 40, observedFrameIntervals: 10}),
      {},
      {budgets: {fps: {warning: 50, error: 30}}},
    )
    expect(fpsWarn.status).toBe('warning')
    expect(fpsWarn.findings).toEqual([
      expect.objectContaining({metric: 'fps', value: 40, status: 'warning', threshold: 50}),
    ])

    const fpsErr = evaluatePerformanceReport(
      'story--budget-fps-obj-err',
      makeMetrics({fps: 25, observedFrameIntervals: 10}),
      {},
      {budgets: {fps: {warning: 50, error: 30}}},
    )
    expect(fpsErr.status).toBe('failed')
    expect(fpsErr.findings).toEqual([
      expect.objectContaining({metric: 'fps', value: 25, status: 'error', threshold: 30}),
    ])

    // Warning-only override past default error bound warns instead of collapsing into error
    const warningOnlyInp = evaluatePerformanceReport(
      'story--budget-inp-warn-only',
      makeMetrics({fps: 60, observedFrameIntervals: 60, inpMs: 700}),
      {},
      {budgets: {inpMs: {warning: 600}}},
    )
    expect(warningOnlyInp.status).toBe('warning')
    expect(warningOnlyInp.findings).toEqual([
      expect.objectContaining({metric: 'inpMs', value: 700, status: 'warning', threshold: 600}),
    ])

    const warningOnlyFps = evaluatePerformanceReport(
      'story--budget-fps-warn-only',
      makeMetrics({fps: 15, observedFrameIntervals: 60}),
      {},
      {budgets: {fps: {warning: 20}}},
    )
    expect(warningOnlyFps.status).toBe('warning')
    expect(warningOnlyFps.findings).toEqual([
      expect.objectContaining({metric: 'fps', value: 15, status: 'warning', threshold: 20}),
    ])
  })

  it('reports insufficient-data when an explicitly budgeted metric cannot be measured', () => {
    const base = {fps: 60, observedFrameIntervals: 10}

    const unsupportedLoaf = evaluatePerformanceReport(
      'story--budget-loaf-unsupported',
      makeMetrics({...base, loafSupported: false}),
      {},
      {budgets: {loafCount: 0}},
    )
    expect(unsupportedLoaf.status).toBe('insufficient-data')
    expect(unsupportedLoaf.findings).toEqual([])
    expect(formatPerformanceFindings(unsupportedLoaf)).toBe(
      'Performance data unavailable for story--budget-loaf-unsupported: a budgeted metric could not be measured.',
    )

    const unsupportedLoafBlocking = evaluatePerformanceReport(
      'story--budget-loaf-blocking-unsupported',
      makeMetrics({...base, loafSupported: false}),
      {},
      {budgets: {totalLoafBlockingDuration: 100}},
    )
    expect(unsupportedLoafBlocking.status).toBe('insufficient-data')

    const unsupportedInp = evaluatePerformanceReport(
      'story--budget-inp-unsupported',
      makeMetrics({...base, eventTimingSupported: false}),
      {},
      {budgets: {inpMs: 100}},
    )
    expect(unsupportedInp.status).toBe('insufficient-data')

    const unsupportedFid = evaluatePerformanceReport(
      'story--budget-fid-unsupported',
      makeMetrics({...base, eventTimingSupported: false}),
      {},
      {budgets: {firstInputDelay: 100}},
    )
    expect(unsupportedFid.status).toBe('insufficient-data')

    const nullMemory = evaluatePerformanceReport(
      'story--budget-memory-unsupported',
      makeMetrics({...base, memoryDeltaMB: null}),
      {},
      {budgets: {memoryDeltaMB: 10}},
    )
    expect(nullMemory.status).toBe('insufficient-data')

    const noContainer = evaluatePerformanceReport(
      'story--budget-dom-unobserved',
      makeMetrics({...base, domElements: null}),
      {},
      {budgets: {domElements: 500}},
    )
    expect(noContainer.status).toBe('insufficient-data')
  })

  it('keeps evaluating budgeted metrics that are supported and skips unmeasurable metrics without a budget', () => {
    const base = {fps: 60, observedFrameIntervals: 10}

    // A legitimate zero from a supported API is still a pass, not insufficient data
    const supportedZero = evaluatePerformanceReport(
      'story--budget-loaf-supported-zero',
      makeMetrics({...base, loafSupported: true, loafCount: 0}),
      {},
      {budgets: {loafCount: 0}},
    )
    expect(supportedZero.status).toBe('passed')

    const supportedOverBudget = evaluatePerformanceReport(
      'story--budget-loaf-supported-over',
      makeMetrics({...base, loafSupported: true, loafCount: 3}),
      {},
      {budgets: {loafCount: 0}},
    )
    expect(supportedOverBudget.status).toBe('failed')

    // Without an explicit budget the unmeasurable metric keeps today's skip behavior
    const unbudgeted = evaluatePerformanceReport(
      'story--no-budget-loaf-unsupported',
      makeMetrics({...base, loafSupported: false, eventTimingSupported: false, memoryDeltaMB: null}),
      {},
      {budgets: {maxFrameTime: 100}},
    )
    expect(unbudgeted.status).toBe('passed')

    // Real findings still take precedence over unmeasurable budgets
    const failedAndUnmeasurable = evaluatePerformanceReport(
      'story--budget-failed-and-unmeasurable',
      makeMetrics({...base, loafSupported: false, longTasks: 5}),
      {},
      {budgets: {loafCount: 0, longTasks: 1}},
    )
    expect(failedAndUnmeasurable.status).toBe('failed')
  })

  // Every budgetable browser metric with an availability rule. Always-measurable metrics are covered below.
  const BUDGET = 1_000_000
  const unmeasurableBudgetCases: {
    name: string
    budgets: PerformanceBudgets
    unmeasurable: Partial<PerformanceMetrics>
  }[] = [
    {name: 'inpMs without Event Timing', budgets: {inpMs: BUDGET}, unmeasurable: {eventTimingSupported: false}},
    {name: 'inpMs without interactions', budgets: {inpMs: BUDGET}, unmeasurable: {interactionCount: 0}},
    {
      name: 'firstInputDelay without Event Timing',
      budgets: {firstInputDelay: BUDGET},
      unmeasurable: {eventTimingSupported: false},
    },
    {
      name: 'firstInputDelay before any input',
      budgets: {firstInputDelay: BUDGET},
      unmeasurable: {firstInputDelay: null},
    },
    {name: 'longTasks without Long Tasks', budgets: {longTasks: BUDGET}, unmeasurable: {longTaskSupported: false}},
    {
      name: 'totalBlockingTime without Long Tasks',
      budgets: {totalBlockingTime: BUDGET},
      unmeasurable: {longTaskSupported: false},
    },
    {name: 'loafCount without LoAF', budgets: {loafCount: BUDGET}, unmeasurable: {loafSupported: false}},
    {
      name: 'totalLoafBlockingDuration without LoAF',
      budgets: {totalLoafBlockingDuration: BUDGET},
      unmeasurable: {loafSupported: false},
    },
    {
      name: 'layoutShiftScore without Layout Instability',
      budgets: {layoutShiftScore: BUDGET},
      unmeasurable: {layoutShiftSupported: false},
    },
    {
      name: 'domMutationsPerSecond without an observed container',
      budgets: {domMutationsPerSecond: BUDGET},
      unmeasurable: {domElements: null},
    },
    {name: 'memoryDeltaMB without memory data', budgets: {memoryDeltaMB: BUDGET}, unmeasurable: {memoryDeltaMB: null}},
    {
      name: 'domElements without an observed container',
      budgets: {domElements: BUDGET},
      unmeasurable: {domElements: null},
    },
    {
      name: 'layerPromotionCandidates before the initial scan',
      budgets: {layerPromotionCandidates: BUDGET},
      unmeasurable: {layerPromotionCandidates: null},
    },
  ]

  // Every metric measurable: all capability flags on, an interaction observed, a container counted.
  const measurableMetrics = {
    fps: 60,
    observedFrameIntervals: 10,
    interactionCount: 3,
    firstInputDelay: 5,
    domElements: 10,
    memoryDeltaMB: 1,
    layerPromotionCandidates: 0,
  } satisfies Partial<PerformanceMetrics>

  it.each(unmeasurableBudgetCases)('reports insufficient-data for $name', ({budgets, unmeasurable}) => {
    const report = evaluatePerformanceReport(
      'story--unmeasurable-budget',
      makeMetrics({...measurableMetrics, ...unmeasurable}),
      {},
      {budgets},
    )
    expect(report.status).toBe('insufficient-data')
    expect(report.findings).toEqual([])
  })

  it.each(unmeasurableBudgetCases)('evaluates $name normally when it is measurable', ({budgets}) => {
    const report = evaluatePerformanceReport('story--measurable-budget', makeMetrics(measurableMetrics), {}, {budgets})
    expect(report.status).toBe('passed')
  })

  it.each(unmeasurableBudgetCases)('skips unbudgeted $name when it is unmeasurable', ({unmeasurable}) => {
    const report = evaluatePerformanceReport(
      'story--unbudgeted-unmeasurable',
      makeMetrics({...measurableMetrics, ...unmeasurable}),
      {},
      {budgets: {maxFrameTime: BUDGET}},
    )
    expect(report.status).toBe('passed')
  })

  it('lets real errors and warnings win over unmeasurable budgets', () => {
    const unsupportedEverything = {
      ...measurableMetrics,
      eventTimingSupported: false,
      longTaskSupported: false,
      layoutShiftSupported: false,
      loafSupported: false,
    }
    const unmeasurableBudgets = {inpMs: BUDGET, longTasks: BUDGET, layoutShiftScore: BUDGET, loafCount: BUDGET}

    const failed = evaluatePerformanceReport(
      'story--unmeasurable-and-failed',
      makeMetrics({...unsupportedEverything, fps: 20}),
      {},
      {budgets: {...unmeasurableBudgets, fps: 45}},
    )
    expect(failed.status).toBe('failed')

    const warned = evaluatePerformanceReport(
      'story--unmeasurable-and-warned',
      makeMetrics({...unsupportedEverything, maxFrameTime: 90}),
      {},
      {budgets: {...unmeasurableBudgets, maxFrameTime: {warning: 80, error: 100}}},
    )
    expect(warned.status).toBe('warning')
  })

  it('treats frame-derived and resource-timing metrics as always measurable', () => {
    const report = evaluatePerformanceReport(
      'story--always-measurable',
      makeMetrics({
        ...measurableMetrics,
        eventTimingSupported: false,
        longTaskSupported: false,
        layoutShiftSupported: false,
        loafSupported: false,
        interactionCount: 0,
        firstInputDelay: null,
        domElements: null,
        memoryDeltaMB: null,
        layerPromotionCandidates: null,
      }),
      {},
      {budgets: {fps: 30, maxFrameTime: BUDGET, inferredDroppedFrames: BUDGET, scriptResourceLoadTime: BUDGET}},
    )
    expect(report.status).toBe('passed')
  })

  const reactBudgetCases: {name: string; budgets: PerformanceBudgets}[] = [
    {name: 'reactPostMountMaxDuration', budgets: {reactPostMountMaxDuration: BUDGET}},
    {name: 'reactRenderCount', budgets: {reactRenderCount: BUDGET}},
    {name: 'slowReactUpdates', budgets: {slowReactUpdates: BUDGET}},
    {name: 'maxCommitLag', budgets: {maxCommitLag: BUDGET}},
  ]

  it.each(reactBudgetCases)('reports insufficient-data for a $name budget without profiler data', ({budgets}) => {
    const report = evaluatePerformanceReport(
      'story--react-budget-no-profilers',
      makeMetrics(measurableMetrics),
      {},
      {budgets},
    )
    expect(report.status).toBe('insufficient-data')
    expect(report.findings).toEqual([])
  })

  it.each(reactBudgetCases)('evaluates a $name budget normally when a profiler reported', ({budgets}) => {
    const report = evaluatePerformanceReport(
      'story--react-budget-profiled',
      makeMetrics(measurableMetrics),
      {'Story(story--react-budget-profiled)': makeReactMetrics()},
      {budgets},
    )
    expect(report.status).toBe('passed')
  })

  it('skips React checks without a React budget even when no profilers exist', () => {
    const report = evaluatePerformanceReport(
      'story--no-react-budget',
      makeMetrics(measurableMetrics),
      {},
      {budgets: {maxFrameTime: BUDGET}},
    )
    expect(report.status).toBe('passed')
  })
})

describe('summarizePerformanceReport', () => {
  it('strips bulky attribution fields and commitLagHistory without mutating the source report', () => {
    const interaction = {
      eventType: 'click',
      duration: 240,
      inputDelay: 20,
      processingTime: 180,
      presentationDelay: 40,
      targetSelector: 'button.primary',
    }
    const loaf = {
      duration: 85,
      blockingDuration: 35,
      renderStart: 50,
      styleAndLayoutStart: 60,
      scriptCount: 1,
      forcedStyleAndLayoutDuration: 12,
      topScript: null,
    }
    const sourceReport = evaluatePerformanceReport(
      'components-table--virtualized',
      makeMetrics({
        fps: 58,
        observedFrameIntervals: 40,
        inpMs: 240,
        lastInteraction: interaction,
        slowestInteraction: interaction,
        interactionsByType: {click: 3},
        lastLoaf: loaf,
        worstLoaf: loaf,
        layoutShiftAttribution: [{startTime: 1200, score: 0.05, sources: []}],
        scriptResources: [{url: 'https://example.test/app.js', initiatorType: 'script', startTime: 10, duration: 45}],
        elementTimings: [
          {
            identifier: 'hero',
            renderTime: 120,
            rawRenderTime: 120,
            loadTime: 100,
            rawLoadTime: 100,
            selector: 'img.hero',
            tagName: 'IMG',
            url: '',
          },
        ],
      }),
      {
        'Story(components-table--virtualized)': makeReactMetrics({
          reactRenderCount: 4,
          reactMountCount: 1,
          maxCommitLag: 12,
          commitLagHistory: [4, 8, 12],
        }),
      },
      {collecting: true, windowMs: 500},
    )

    const summary = summarizePerformanceReport(sourceReport)

    expect(summary.version).toBe(2)
    expect(summary.detail).toBe('summary')
    expect(summary.storyId).toBe(sourceReport.storyId)
    expect(summary.status).toBe(sourceReport.status)
    expect(summary.measurement).toEqual(sourceReport.measurement)
    expect(summary.findings).toEqual(sourceReport.findings)
    expect(summary.metrics.fps).toBe(58)
    expect(summary.metrics.inpMs).toBe(240)

    const strippedMetricKeys = [
      'lastInteraction',
      'slowestInteraction',
      'interactionsByType',
      'lastLoaf',
      'worstLoaf',
      'layoutShiftAttribution',
      'scriptResources',
      'elementTimings',
    ]
    for (const key of strippedMetricKeys) {
      expect(key in summary.metrics).toBe(false)
      expect(key in sourceReport.metrics).toBe(true)
    }

    const profilerKey = 'Story(components-table--virtualized)'
    expect(summary.profilers[profilerKey]).toBeDefined()
    expect(summary.profilers[profilerKey]?.reactRenderCount).toBe(4)
    expect(summary.profilers[profilerKey]?.maxCommitLag).toBe(12)
    expect('commitLagHistory' in (summary.profilers[profilerKey] ?? {})).toBe(false)
    expect(sourceReport.profilers[profilerKey]?.commitLagHistory).toEqual([4, 8, 12])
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
