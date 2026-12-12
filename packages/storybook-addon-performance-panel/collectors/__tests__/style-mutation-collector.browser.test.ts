import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {OverheadTelemetry} from '../../core/overhead-telemetry'
import {DOM_MUTATION_SAMPLE_INTERVAL_MS, StyleMutationCollector} from '../style-mutation-collector'

// Helper to wait for MutationObserver callbacks (microtask)
const flushMutations = () => new Promise(resolve => setTimeout(resolve, 0))

describe('StyleMutationCollector', () => {
  let collector: StyleMutationCollector
  let container: HTMLElement
  let telemetry: OverheadTelemetry

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    telemetry = new OverheadTelemetry()
    collector = new StyleMutationCollector(telemetry)
    collector.setContainer(container)
  })

  afterEach(() => {
    collector.stop()
    container.remove()
  })

  describe('getMetrics', () => {
    it('returns initial metrics', () => {
      const metrics = collector.getMetrics()
      expect(metrics.styleWrites).toBe(0)
      expect(metrics.cssVarChanges).toBe(0)
      expect(metrics.domMutationFrames).toEqual([])
      expect(metrics.domMutationSampleDurationsMs).toEqual([])
      expect(metrics.thrashingScore).toBe(0)
    })
  })

  describe('style tracking', () => {
    it('counts style attribute changes', async () => {
      collector.start()

      const el = document.createElement('div')
      container.appendChild(el)

      el.style.color = 'red'
      await flushMutations()

      const metrics = collector.getMetrics()
      expect(metrics.styleWrites).toBe(1)
      expect(telemetry.snapshot().callbacks['style.mutations']?.count).toBeGreaterThan(0)
      expect(telemetry.snapshot().scans['style.mutation-records']).toBeGreaterThan(0)

      container.removeChild(el)
    })

    it('counts CSS variable changes', async () => {
      collector.start()

      const el = document.createElement('div')
      container.appendChild(el)

      el.style.setProperty('--my-color', 'blue')
      await flushMutations()

      const metrics = collector.getMetrics()
      expect(metrics.cssVarChanges).toBeGreaterThanOrEqual(1)

      container.removeChild(el)
    })
  })

  describe('DOM mutation tracking', () => {
    it('counts DOM mutations', async () => {
      collector.start()

      const parent = document.createElement('div')
      container.appendChild(parent)

      parent.appendChild(document.createElement('span'))
      parent.appendChild(document.createElement('span'))
      await flushMutations()

      // DOM mutations are sampled on interval, so just verify observer is working
      // by checking that stop doesn't throw
      expect(() => {
        collector.stop()
      }).not.toThrow()

      container.removeChild(parent)
    })

    it('includes pending partial DOM mutations in getMetrics() before the 200ms sample interval elapses', async () => {
      let mockNow = 10_000
      vi.spyOn(performance, 'now').mockImplementation(() => mockNow)
      vi.useFakeTimers({toFake: ['setInterval', 'clearInterval']})

      try {
        collector.start()

        for (let i = 0; i < 25; i++) {
          const el = document.createElement('span')
          container.appendChild(el)
          container.removeChild(el)
        }
        await flushMutations()

        // Advance less than the 200ms sample interval without firing setInterval
        mockNow += 50

        const metrics = collector.getMetrics()
        const totalMutations = metrics.domMutationFrames.reduce((sum, count) => sum + count, 0)

        expect(metrics.domMutationFrames.length).toBeGreaterThan(0)
        expect(totalMutations).toBeGreaterThanOrEqual(50)
        expect(metrics.domMutationSampleDurationsMs).toHaveLength(metrics.domMutationFrames.length)
        expect(metrics.domMutationSampleDurationsMs.every(duration => duration > 0)).toBe(true)
      } finally {
        vi.useRealTimers()
        vi.restoreAllMocks()
      }
    })

    it('includes idle time since the last sample in getMetrics() so it dilutes the mutation rate', async () => {
      let mockNow = 10_000
      vi.spyOn(performance, 'now').mockImplementation(() => mockNow)
      vi.useFakeTimers({toFake: ['setInterval', 'clearInterval']})

      try {
        collector.start()

        container.appendChild(document.createElement('span'))
        await flushMutations()

        mockNow += DOM_MUTATION_SAMPLE_INTERVAL_MS
        vi.advanceTimersByTime(DOM_MUTATION_SAMPLE_INTERVAL_MS)

        // Idle for less than a full interval after the last sample
        mockNow += 190

        const metrics = collector.getMetrics()
        expect(metrics.domMutationFrames).toEqual([1, 0])
        expect(metrics.domMutationSampleDurationsMs).toEqual([DOM_MUTATION_SAMPLE_INTERVAL_MS, 190])
      } finally {
        vi.useRealTimers()
        vi.restoreAllMocks()
      }
    })
  })

  describe('checkThrashing', () => {
    it('increments thrashing score for long frames after style writes', async () => {
      // Mock performance.now to control timing
      let mockNow = 1000
      vi.spyOn(performance, 'now').mockImplementation(() => mockNow)

      collector.start()

      const el = document.createElement('div')
      container.appendChild(el)

      el.style.width = '100px'
      await flushMutations()

      // Advance time slightly (within 50ms window)
      mockNow += 10

      // Check thrashing with a long frame time (>50ms threshold)
      collector.checkThrashing(60)

      const metrics = collector.getMetrics()
      expect(metrics.thrashingScore).toBe(1)

      container.removeChild(el)
      vi.restoreAllMocks()
    })

    it('does not increment for short frames', async () => {
      // Mock performance.now to control timing
      let mockNow = 1000
      vi.spyOn(performance, 'now').mockImplementation(() => mockNow)

      collector.start()

      const el = document.createElement('div')
      container.appendChild(el)

      el.style.width = '100px'
      await flushMutations()

      mockNow += 10

      // Check with a short frame time (below 50ms threshold)
      collector.checkThrashing(10)

      const metrics = collector.getMetrics()
      expect(metrics.thrashingScore).toBe(0)

      container.removeChild(el)
      vi.restoreAllMocks()
    })
  })

  describe('reset', () => {
    it('clears all metrics', async () => {
      collector.start()

      const el = document.createElement('div')
      container.appendChild(el)

      el.style.color = 'red'
      await flushMutations()

      collector.reset()

      const metrics = collector.getMetrics()
      expect(metrics.styleWrites).toBe(0)
      expect(metrics.cssVarChanges).toBe(0)
      expect(metrics.domMutationFrames).toEqual([])
      expect(metrics.domMutationSampleDurationsMs).toEqual([])
      expect(metrics.thrashingScore).toBe(0)

      container.removeChild(el)
    })

    it('re-anchors DOM mutation sample timestamp on reset while running', async () => {
      let mockNow = 60_000
      vi.spyOn(performance, 'now').mockImplementation(() => mockNow)
      vi.useFakeTimers({toFake: ['setInterval', 'clearInterval']})

      try {
        collector.start()

        // Simulate time passing before reset()
        mockNow = 120_000
        collector.reset()

        // Mutate DOM immediately after reset()
        for (let i = 0; i < 10; i++) {
          container.appendChild(document.createElement('span'))
        }
        await flushMutations()

        // Advance one 200ms sampling interval
        mockNow += DOM_MUTATION_SAMPLE_INTERVAL_MS
        vi.advanceTimersByTime(DOM_MUTATION_SAMPLE_INTERVAL_MS)

        const metrics = collector.getMetrics()
        expect(metrics.domMutationFrames).toEqual([10])
        expect(metrics.domMutationSampleDurationsMs).toEqual([DOM_MUTATION_SAMPLE_INTERVAL_MS])

        const totalDuration = metrics.domMutationSampleDurationsMs.reduce((sum, d) => sum + d, 0)
        const totalMutations = metrics.domMutationFrames.reduce((sum, count) => sum + count, 0)
        const mutationsPerSecond = Math.round((totalMutations * 1000) / totalDuration)
        expect(mutationsPerSecond).toBe(50)
      } finally {
        vi.useRealTimers()
        vi.restoreAllMocks()
      }
    })

    it('ignores style changes outside the story container', async () => {
      collector.start()
      const storyElement = document.createElement('div')
      const outsideElement = document.createElement('div')
      container.appendChild(storyElement)
      document.body.appendChild(outsideElement)

      storyElement.style.color = 'red'
      outsideElement.style.color = 'blue'
      await flushMutations()

      expect(collector.getMetrics().styleWrites).toBe(1)
      outsideElement.remove()
    })
  })

  describe('stop', () => {
    it('stops without error', () => {
      collector.start()
      expect(() => {
        collector.stop()
      }).not.toThrow()
    })

    it('can be stopped without starting', () => {
      expect(() => {
        collector.stop()
      }).not.toThrow()
    })
  })
})
