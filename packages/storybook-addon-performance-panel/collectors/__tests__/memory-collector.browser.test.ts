import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {MemoryCollector} from '../../collectors/memory-collector'

describe('MemoryCollector', () => {
  let collector: MemoryCollector

  beforeEach(() => {
    // Mock performance.memory (Chrome-only API)
    vi.stubGlobal('performance', {
      // eslint-disable-next-line @typescript-eslint/no-misused-spread
      ...performance,
      memory: {
        usedJSHeapSize: 50 * 1024 * 1024, // 50MB
        totalJSHeapSize: 100 * 1024 * 1024,
        jsHeapSizeLimit: 200 * 1024 * 1024,
      },
      now: performance.now.bind(performance),
    })

    collector = new MemoryCollector()
  })

  afterEach(() => {
    collector.stop()
    vi.unstubAllGlobals()
  })

  describe('start', () => {
    it('captures baseline memory', () => {
      collector.start()

      const metrics = collector.getMetrics()
      expect(metrics.baselineMemoryMB).toBeCloseTo(50, 0)
      expect(metrics.peakMemoryMB).toBeCloseTo(50, 0)
      expect(metrics.lastMemoryMB).toBeCloseTo(50, 0)
    })
  })

  describe('resume', () => {
    it('keeps baseline and peak across stop() and start(), and re-baselines on reset()', () => {
      let usedHeapMB = 50

      vi.stubGlobal('performance', {
        // eslint-disable-next-line @typescript-eslint/no-misused-spread
        ...performance,
        memory: {
          get usedJSHeapSize() {
            return usedHeapMB * 1024 * 1024
          },
          totalJSHeapSize: 100 * 1024 * 1024,
          jsHeapSizeLimit: 200 * 1024 * 1024,
        },
        now: performance.now.bind(performance),
      })

      collector = new MemoryCollector()
      collector.start()

      usedHeapMB = 80
      collector.update()
      collector.stop()

      usedHeapMB = 70
      collector.start()

      let metrics = collector.getMetrics()
      expect(metrics.baselineMemoryMB).toBe(50)
      expect(metrics.peakMemoryMB).toBe(80)
      expect(metrics.lastMemoryMB).toBe(70)

      collector.reset()

      metrics = collector.getMetrics()
      expect(metrics.baselineMemoryMB).toBe(70)
      expect(metrics.peakMemoryMB).toBe(70)
      expect(metrics.lastMemoryMB).toBe(70)
    })
  })

  describe('update', () => {
    it('tracks memory changes', () => {
      collector.start()

      // Simulate memory increase
      vi.stubGlobal('performance', {
        // eslint-disable-next-line @typescript-eslint/no-misused-spread
        ...performance,
        memory: {
          usedJSHeapSize: 60 * 1024 * 1024, // 60MB
          totalJSHeapSize: 100 * 1024 * 1024,
          jsHeapSizeLimit: 200 * 1024 * 1024,
        },
        now: performance.now.bind(performance),
      })

      collector.update()

      const metrics = collector.getMetrics()
      expect(metrics.lastMemoryMB).toBeCloseTo(60, 0)
      expect(metrics.peakMemoryMB).toBeCloseTo(60, 0)
    })

    it('tracks peak memory', () => {
      collector.start()

      // Memory goes up
      vi.stubGlobal('performance', {
        // eslint-disable-next-line @typescript-eslint/no-misused-spread
        ...performance,
        memory: {
          usedJSHeapSize: 80 * 1024 * 1024,
          totalJSHeapSize: 100 * 1024 * 1024,
          jsHeapSizeLimit: 200 * 1024 * 1024,
        },
        now: performance.now.bind(performance),
      })
      collector.update()

      // Memory goes down
      vi.stubGlobal('performance', {
        // eslint-disable-next-line @typescript-eslint/no-misused-spread
        ...performance,
        memory: {
          usedJSHeapSize: 60 * 1024 * 1024,
          totalJSHeapSize: 100 * 1024 * 1024,
          jsHeapSizeLimit: 200 * 1024 * 1024,
        },
        now: performance.now.bind(performance),
      })
      collector.update()

      const metrics = collector.getMetrics()
      expect(metrics.lastMemoryMB).toBeCloseTo(60, 0)
      expect(metrics.peakMemoryMB).toBeCloseTo(80, 0) // Peak is still 80
    })

    it('adds to memory history', () => {
      collector.start()
      collector.update()
      collector.update()

      const metrics = collector.getMetrics()
      expect(metrics.memoryHistory.length).toBeGreaterThan(0)
    })

    it('does not skew gcPressure on sub-interval sample() calls while still updating lastMemoryMB', () => {
      let mockNow = 1000
      let usedHeapMB = 50

      vi.stubGlobal('performance', {
        // eslint-disable-next-line @typescript-eslint/no-misused-spread
        ...performance,
        memory: {
          get usedJSHeapSize() {
            return usedHeapMB * 1024 * 1024
          },
          totalJSHeapSize: 100 * 1024 * 1024,
          jsHeapSizeLimit: 200 * 1024 * 1024,
        },
        now: () => mockNow,
      })

      collector = new MemoryCollector()
      collector.start()

      // Advance a full 200ms interval with +10MB growth -> 50 MB/s GC pressure
      mockNow = 1200
      usedHeapMB = 60
      collector.sample()
      expect(collector.getMetrics().gcPressure).toBe(50)

      // Poll 5 times within the next 50ms at steady 60MB -> gcPressure must not decay
      for (const t of [1210, 1220, 1230, 1240, 1250]) {
        mockNow = t
        collector.sample()
      }
      expect(collector.getMetrics().gcPressure).toBe(50)

      // Heap jumps to 65MB at t = 1250 -> lastMemoryMB still updates immediately without skewing gcPressure
      usedHeapMB = 65
      collector.sample()
      expect(collector.getMetrics().lastMemoryMB).toBe(65)
      expect(collector.getMetrics().peakMemoryMB).toBe(65)
      expect(collector.getMetrics().gcPressure).toBe(50)
    })
  })

  describe('reset', () => {
    it('resets baseline to current', () => {
      collector.start()

      // Change memory
      vi.stubGlobal('performance', {
        // eslint-disable-next-line @typescript-eslint/no-misused-spread
        ...performance,
        memory: {
          usedJSHeapSize: 70 * 1024 * 1024,
          totalJSHeapSize: 100 * 1024 * 1024,
          jsHeapSizeLimit: 200 * 1024 * 1024,
        },
        now: performance.now.bind(performance),
      })

      collector.reset()

      const metrics = collector.getMetrics()
      expect(metrics.baselineMemoryMB).toBeCloseTo(70, 0)
      expect(metrics.peakMemoryMB).toBeCloseTo(70, 0)
      expect(metrics.memoryHistory).toEqual([])
      expect(metrics.gcPressure).toBe(0)
    })
  })

  describe('when memory API is not available', () => {
    it('returns null values', () => {
      vi.stubGlobal('performance', {
        // eslint-disable-next-line @typescript-eslint/no-misused-spread
        ...performance,
        memory: undefined,
        now: performance.now.bind(performance),
      })

      collector = new MemoryCollector()
      collector.start()

      const metrics = collector.getMetrics()
      expect(metrics.baselineMemoryMB).toBeNull()
      expect(metrics.peakMemoryMB).toBeNull()
      expect(metrics.lastMemoryMB).toBeNull()
    })
  })
})
