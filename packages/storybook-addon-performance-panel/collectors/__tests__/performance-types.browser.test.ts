import {describe, expect, it} from 'vitest'

import {
  ADDON_ID,
  DEFAULT_METRICS,
  getStatusVariant,
  getZeroIsGoodStatus,
  PANEL_ID,
  PERF_EVENTS,
  PERFORMANCE_METRIC_METADATA,
  THRESHOLDS,
} from '../../core/performance-types'

describe('getStatusVariant', () => {
  describe('when higherIsBetter is false (default)', () => {
    it('returns success when value is below good threshold', () => {
      expect(getStatusVariant(5, 10, 20)).toBe('success')
    })

    it('returns success when value equals good threshold', () => {
      expect(getStatusVariant(10, 10, 20)).toBe('success')
    })

    it('returns warning when value is between good and warning', () => {
      expect(getStatusVariant(15, 10, 20)).toBe('warning')
    })

    it('returns warning when value equals warning threshold', () => {
      expect(getStatusVariant(20, 10, 20)).toBe('warning')
    })

    it('returns error when value exceeds warning threshold', () => {
      expect(getStatusVariant(25, 10, 20)).toBe('error')
    })
  })

  describe('when higherIsBetter is true', () => {
    it('returns success when value is above good threshold', () => {
      expect(getStatusVariant(60, 55, 30, true)).toBe('success')
    })

    it('returns success when value equals good threshold', () => {
      expect(getStatusVariant(55, 55, 30, true)).toBe('success')
    })

    it('returns warning when value is between warning and good', () => {
      expect(getStatusVariant(40, 55, 30, true)).toBe('warning')
    })

    it('returns warning when value equals warning threshold', () => {
      expect(getStatusVariant(30, 55, 30, true)).toBe('warning')
    })

    it('returns error when value is below warning threshold', () => {
      expect(getStatusVariant(20, 55, 30, true)).toBe('error')
    })
  })
})

describe('getZeroIsGoodStatus', () => {
  it('returns success when value is zero', () => {
    expect(getZeroIsGoodStatus(0)).toBe('success')
  })

  it('returns error when value is positive', () => {
    expect(getZeroIsGoodStatus(1)).toBe('error')
    expect(getZeroIsGoodStatus(100)).toBe('error')
  })

  it('returns error when value is negative', () => {
    expect(getZeroIsGoodStatus(-1)).toBe('error')
  })
})

describe('THRESHOLDS', () => {
  it('has FPS thresholds in correct order', () => {
    expect(THRESHOLDS.FPS_GOOD).toBeGreaterThan(THRESHOLDS.FPS_WARNING)
  })

  it('has frame time thresholds in correct order', () => {
    expect(THRESHOLDS.FRAME_TIME_TARGET).toBeLessThan(THRESHOLDS.FRAME_TIME_WARNING)
  })

  it('has INP thresholds matching Web Vitals spec', () => {
    expect(THRESHOLDS.INP_GOOD).toBe(200)
    expect(THRESHOLDS.INP_WARNING).toBe(500)
  })

  it('has CLS thresholds matching Web Vitals spec', () => {
    expect(THRESHOLDS.CLS_GOOD).toBe(0.1)
    expect(THRESHOLDS.CLS_WARNING).toBe(0.25)
  })

  it('has TBT thresholds matching Lighthouse spec', () => {
    expect(THRESHOLDS.TBT_WARNING).toBe(200)
    expect(THRESHOLDS.TBT_DANGER).toBe(600)
  })

  it('sets DOM mutation thresholds as a per-second rate', () => {
    expect(THRESHOLDS.DOM_MUTATIONS_PER_SECOND_WARNING).toBe(250)
    expect(THRESHOLDS.DOM_MUTATIONS_PER_SECOND_DANGER).toBe(1000)
  })

  it('has FID, DOM, script load time, and React render count thresholds in correct order', () => {
    expect(THRESHOLDS.FID_GOOD).toBe(100)
    expect(THRESHOLDS.FID_WARNING).toBe(300)
    expect(THRESHOLDS.DOM_ELEMENTS_WARNING).toBe(1500)
    expect(THRESHOLDS.DOM_ELEMENTS_DANGER).toBe(3000)
    expect(THRESHOLDS.SCRIPT_LOAD_TIME_WARNING).toBe(500)
    expect(THRESHOLDS.SCRIPT_LOAD_TIME_DANGER).toBe(1500)
    expect(THRESHOLDS.REACT_RENDER_COUNT_WARNING).toBe(20)
    expect(THRESHOLDS.REACT_RENDER_COUNT_DANGER).toBe(50)
  })
})

describe('DEFAULT_METRICS', () => {
  it('has fps initialized to 0', () => {
    expect(DEFAULT_METRICS.fps).toBe(0)
  })

  it('has frameStability initialized to 100', () => {
    expect(DEFAULT_METRICS.frameStability).toBe(100)
  })

  it('has null memory values', () => {
    expect(DEFAULT_METRICS.memoryUsedMB).toBeNull()
    expect(DEFAULT_METRICS.memoryDeltaMB).toBeNull()
    expect(DEFAULT_METRICS.peakMemoryMB).toBeNull()
  })

  it('has empty history arrays', () => {
    expect(DEFAULT_METRICS.fpsHistory).toEqual([])
    expect(DEFAULT_METRICS.frameTimeHistory).toEqual([])
    expect(DEFAULT_METRICS.memoryHistory).toEqual([])
  })

  it('initializes canonical metric fields', () => {
    expect(DEFAULT_METRICS.inferredDroppedFrames).toBe(0)
    expect(DEFAULT_METRICS.pointerFrameInterval).toBe(0)
    expect(DEFAULT_METRICS.maxPointerFrameInterval).toBe(0)
    expect(DEFAULT_METRICS.pointerFrameJitter).toBe(0)
    expect(DEFAULT_METRICS.initialPaintMilestones).toBe(0)
    expect(DEFAULT_METRICS.scriptResourceLoadTime).toBe(0)
    expect(DEFAULT_METRICS.layerPromotionCandidates).toBeNull()
    expect(DEFAULT_METRICS.domMutationsPerSecond).toBe(0)
    expect(DEFAULT_METRICS.avgInputDelay).toBe(0)
    expect(DEFAULT_METRICS.avgProcessingTime).toBe(0)
    expect(DEFAULT_METRICS.avgPresentationDelay).toBe(0)
  })
})

describe('PERFORMANCE_METRIC_METADATA', () => {
  it('has metadata for every public metric', () => {
    expect(new Set(Object.keys(PERFORMANCE_METRIC_METADATA))).toEqual(new Set(Object.keys(DEFAULT_METRICS)))
  })

  it('identifies provenance, quality, and units', () => {
    expect(PERFORMANCE_METRIC_METADATA.initialPaintMilestones).toEqual({
      provenance: 'native',
      quality: 'high',
      unit: 'count',
    })
    expect(PERFORMANCE_METRIC_METADATA.domMutationsPerSecond).toEqual({
      provenance: 'derived',
      quality: 'medium',
      unit: 'per-second',
    })
    expect(PERFORMANCE_METRIC_METADATA.avgInputDelay).toEqual({
      provenance: 'derived',
      quality: 'high',
      unit: 'milliseconds',
    })
    expect(PERFORMANCE_METRIC_METADATA.avgProcessingTime).toEqual({
      provenance: 'derived',
      quality: 'high',
      unit: 'milliseconds',
    })
    expect(PERFORMANCE_METRIC_METADATA.avgPresentationDelay).toEqual({
      provenance: 'derived',
      quality: 'high',
      unit: 'milliseconds',
    })
    expect(PERFORMANCE_METRIC_METADATA.layerPromotionCandidates.quality).toBe('low')
    expect(PERFORMANCE_METRIC_METADATA.estimatedRefreshRate.unit).toBe('hertz')
    expect(PERFORMANCE_METRIC_METADATA.inferredDroppedFrames.provenance).toBe('heuristic')
  })
})

describe('Addon identifiers', () => {
  it('has correct addon ID', () => {
    expect(ADDON_ID).toBe('storybook-addon-performance-panel')
  })

  it('has panel ID derived from addon ID', () => {
    expect(PANEL_ID).toBe('storybook-addon-performance-panel/panel')
  })

  it('has event names namespaced with addon ID', () => {
    expect(PERF_EVENTS.METRICS_UPDATE).toContain(ADDON_ID)
    expect(PERF_EVENTS.RESET).toContain(ADDON_ID)
    expect(PERF_EVENTS.REQUEST_METRICS).toContain(ADDON_ID)
    expect(PERF_EVENTS.REQUEST_REPORT).toContain(ADDON_ID)
    expect(PERF_EVENTS.REPORT_RESPONSE).toContain(ADDON_ID)
    expect(PERF_EVENTS.CANCEL_REPORT).toContain(ADDON_ID)
  })
})
