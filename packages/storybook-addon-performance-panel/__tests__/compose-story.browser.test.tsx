import {
  composeStory,
  type Decorator,
  type Meta,
  type ReactRenderer,
  setProjectAnnotations,
  type StoryObj,
} from '@storybook/react'
import type {ProjectAnnotations} from 'storybook/internal/types'
import {installNoopChannel} from 'storybook/preview-api'
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it} from 'vitest'

import type {PerformanceReport} from '../core/performance-report'
import {getActiveCore, setActiveCore} from '../core/preview-core'
import previewReact from '../preview-react'
import {disableHeadlessCollection, enableHeadlessCollection, getStoryMetrics} from '../test'

function SampleCard({label}: {label: string}) {
  return <div data-testid="card">{label}</div>
}

const reactPreviewAnnotations = previewReact as ProjectAnnotations<ReactRenderer>

describe('real Storybook 11 composeStory integration', () => {
  let root: HTMLDivElement | null = null

  beforeAll(() => {
    installNoopChannel()
    setProjectAnnotations([])
  })

  afterAll(() => {
    setProjectAnnotations([])
  })

  beforeEach(() => {
    root = document.createElement('div')
    root.id = 'storybook-root'
    document.body.appendChild(root)
  })

  afterEach(() => {
    disableHeadlessCollection()
    getActiveCore()?.stop()
    setActiveCore(null)
    root?.remove()
    root = null
  })

  it('runs beforeEach, decorators, and afterEach end-to-end and attaches a v2 performance report', async () => {
    const meta = {
      title: 'Integration/SampleCard',
      component: SampleCard,
    } satisfies Meta<typeof SampleCard>

    const story = {
      args: {label: 'Hello Storybook 11'},
      parameters: {
        performancePanel: {
          report: true,
          budgets: {
            fps: 0,
            maxFrameTime: 10_000,
            inferredDroppedFrames: 10_000,
          },
        },
      },
    } satisfies StoryObj<typeof meta>

    const Story = composeStory(story, meta, reactPreviewAnnotations, 'Default')

    await Story.run({canvasElement: root ?? undefined})

    const perfReports = Story.reporting.reports.filter(entry => entry.type === 'performance')
    expect(perfReports).toHaveLength(1)

    const reportEntry = perfReports[0]
    expect(reportEntry).toMatchObject({
      type: 'performance',
      version: 2,
      status: 'passed',
    })

    const result = reportEntry?.result as PerformanceReport
    expect(result).toMatchObject({
      version: 2,
      storyId: Story.id,
      status: 'passed',
      measurement: {
        collecting: true,
        observedFrames: expect.any(Number) as number,
      },
    })
    expect(result.measurement.observedFrames).toBeGreaterThan(0)

    const profilerKey = `Story(${Story.id})`
    expect(result.profilers[profilerKey]?.reactMountCount).toBeGreaterThanOrEqual(1)
  })

  it('resets stale metrics via real beforeEach when rerunning the same story', async () => {
    enableHeadlessCollection()

    const meta = {
      title: 'Integration/RerunCard',
      component: SampleCard,
    } satisfies Meta<typeof SampleCard>

    const story = {
      args: {label: 'Rerun check'},
      parameters: {
        performancePanel: {
          budgets: {
            fps: 0,
            maxFrameTime: 10_000,
            inferredDroppedFrames: 10_000,
          },
        },
      },
    } satisfies StoryObj<typeof meta>

    const Story = composeStory(story, meta, reactPreviewAnnotations, 'Rerun')
    const profilerKey = `Story(${Story.id})`

    await Story.run({canvasElement: root ?? undefined})
    expect(getStoryMetrics()?.profilers[profilerKey]?.reactMountCount).toBe(1)

    await Story.run({canvasElement: root ?? undefined})

    const perfReports = Story.reporting.reports.filter(entry => entry.type === 'performance')
    expect(perfReports).toHaveLength(2)

    const secondResult = perfReports[1]?.result as PerformanceReport
    expect(secondResult.profilers[profilerKey]?.reactMountCount).toBe(1)
    expect(getStoryMetrics()?.profilers[profilerKey]?.reactMountCount).toBe(1)
  })

  it('rejects Story.run() when failOnError is true and a custom budget is exceeded', async () => {
    const meta = {
      title: 'Integration/BudgetExceededCard',
      component: SampleCard,
    } satisfies Meta<typeof SampleCard>

    const story = {
      args: {label: 'Exceeds DOM budget'},
      parameters: {
        performancePanel: {
          report: true,
          failOnError: true,
          budgets: {
            domElements: 0,
          },
        },
      },
    } satisfies StoryObj<typeof meta>

    const Story = composeStory(story, meta, reactPreviewAnnotations, 'BudgetExceeded')

    await expect(Story.run({canvasElement: root ?? undefined})).rejects.toThrow(/Performance budget exceeded/)

    const perfReports = Story.reporting.reports.filter(entry => entry.type === 'performance')
    expect(perfReports).toHaveLength(1)
    expect(perfReports[0]?.status).toBe('failed')

    const result = perfReports[0]?.result as PerformanceReport
    expect(result.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          metric: 'domElements',
          status: 'error',
          threshold: 0,
        }),
      ]),
    )
  })

  it('rejects Story.run() with no canvasElement and no #storybook-root (addon-vitest style) when a budget is exceeded', async () => {
    // addon-vitest calls `composedStory.run(undefined)`; portable stories then render into a fresh,
    // id-less div appended to body, so nothing with id `storybook-root` exists.
    root?.remove()
    root = null
    expect(document.getElementById('storybook-root')).toBeNull()

    const meta = {
      title: 'Integration/NoRootBudgetExceededCard',
      component: SampleCard,
    } satisfies Meta<typeof SampleCard>

    const story = {
      args: {label: 'Exceeds DOM budget without #storybook-root'},
      parameters: {
        performancePanel: {
          report: true,
          failOnError: true,
          budgets: {
            domElements: 0,
          },
        },
      },
    } satisfies StoryObj<typeof meta>

    const Story = composeStory(story, meta, reactPreviewAnnotations, 'NoRootBudgetExceeded')

    await expect(Story.run()).rejects.toThrow(/Performance budget exceeded/)

    const perfReports = Story.reporting.reports.filter(entry => entry.type === 'performance')
    expect(perfReports).toHaveLength(1)
    expect(perfReports[0]?.status).toBe('failed')

    const result = perfReports[0]?.result as PerformanceReport
    expect(result.metrics.domElements).toBeGreaterThan(0)
    expect(result.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          metric: 'domElements',
          status: 'error',
          threshold: 0,
        }),
      ]),
    )
  })

  it('takes the zero-cost no-op path for non-opted-in stories in Vitest and clears any stale core', async () => {
    const meta = {
      title: 'Integration/OptOutCard',
      component: SampleCard,
    } satisfies Meta<typeof SampleCard>

    const optedInStory = {
      args: {label: 'Opted in'},
      parameters: {
        performancePanel: {
          report: true,
          budgets: {
            fps: 0,
            maxFrameTime: 10_000,
            inferredDroppedFrames: 10_000,
          },
        },
      },
    } satisfies StoryObj<typeof meta>

    const optedOutStory = {
      args: {label: 'Opted out'},
    } satisfies StoryObj<typeof meta>

    const OptedIn = composeStory(optedInStory, meta, reactPreviewAnnotations, 'OptedIn')
    const OptedOut = composeStory(optedOutStory, meta, reactPreviewAnnotations, 'OptedOut')

    await OptedIn.run({canvasElement: root ?? undefined})
    expect(getActiveCore()?.storyId).toBe(OptedIn.id)

    await OptedOut.run({canvasElement: root ?? undefined})
    expect(getActiveCore()).toBeNull()
    expect(getStoryMetrics()).toBeNull()
    expect(OptedOut.reporting.reports.filter(entry => entry.type === 'performance')).toHaveLength(0)
  })

  it('invokes inner decorators synchronously without introducing a <Story /> React fiber boundary', async () => {
    const innerDecoratorCalls: string[] = []
    const trackDecorator: Decorator = (Story, context) => {
      innerDecoratorCalls.push(context.id)
      return Story(context)
    }

    const meta = {
      title: 'Integration/DecoratorFiber',
      component: SampleCard,
      decorators: [trackDecorator],
    } satisfies Meta<typeof SampleCard>

    const Skipped = composeStory({args: {label: 'Skipped'}}, meta, reactPreviewAnnotations, 'Skipped')
    const Profiled = composeStory(
      {
        args: {label: 'Profiled'},
        parameters: {
          performancePanel: {
            report: true,
            budgets: {fps: 0, maxFrameTime: 10_000, inferredDroppedFrames: 10_000},
          },
        },
      },
      meta,
      reactPreviewAnnotations,
      'Profiled',
    )

    // Calling the composed story runs inner decorators synchronously during Storybook's
    // decoration pass rather than deferring them into a <Story /> React component fiber.
    Skipped()
    expect(innerDecoratorCalls).toEqual([Skipped.id])

    innerDecoratorCalls.length = 0
    Profiled()
    expect(innerDecoratorCalls).toEqual([Profiled.id])

    innerDecoratorCalls.length = 0
    await Skipped.run({canvasElement: root ?? undefined})
    expect(innerDecoratorCalls).toEqual([Skipped.id])

    innerDecoratorCalls.length = 0
    await Profiled.run({canvasElement: root ?? undefined})
    expect(innerDecoratorCalls).toEqual([Profiled.id])
    expect(getStoryMetrics()?.profilers[`Story(${Profiled.id})`]?.reactMountCount).toBe(1)
  })
})
