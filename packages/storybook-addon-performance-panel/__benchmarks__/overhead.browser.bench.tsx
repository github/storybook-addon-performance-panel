import type {ReactNode} from 'react'
import {flushSync} from 'react-dom'
import {createRoot, type Root} from 'react-dom/client'
import {addons} from 'storybook/preview-api'
import {afterAll, beforeAll, type BenchCompareOptions, describe, test, vi} from 'vitest'

import {ATTRIBUTION_ENTRY_LIMIT, ATTRIBUTION_SOURCE_LIMIT} from '../collectors/attribution'
import {OverheadTelemetry} from '../core/overhead-telemetry'
import {DEFAULT_METRICS, PERF_EVENTS, type PerformanceMetrics} from '../core/performance-types'
import {PerformanceMonitorCore, setActiveCore} from '../core/preview-core'
import {withReactProfiler} from '../decorators/react'
import {withPerformanceMonitor} from '../decorators/universal'

vi.mock('storybook/preview-api', () => {
  type Listener = (...args: unknown[]) => void

  const listeners = new Map<string, Set<Listener>>()
  const channel = {
    emit(event: string, ...args: unknown[]) {
      for (const listener of listeners.get(event) ?? []) listener(...args)
    },
    on(event: string, listener: Listener) {
      const eventListeners = listeners.get(event) ?? new Set<Listener>()
      eventListeners.add(listener)
      listeners.set(event, eventListeners)
    },
    off(event: string, listener: Listener) {
      listeners.get(event)?.delete(listener)
    },
  }

  return {addons: {getChannel: () => channel}}
})

type LifecycleState = 'addon disabled' | 'panel hidden' | 'panel visible'

interface WorkloadHarness {
  run: () => Promise<void>
  options: BenchCompareOptions
}

const LIFECYCLE_STATES: readonly LifecycleState[] = ['addon disabled', 'panel hidden', 'panel visible']
const BASE_OPTIONS = {
  iterations: 20,
  time: 500,
  warmupIterations: 5,
  warmupTime: 100,
} satisfies BenchCompareOptions
const DOM_ROW_COUNT = 60
const REACT_ROW_COUNT = 60

// Let observer callbacks settle without the nested timer clamp affecting samples.
const pendingYields: (() => void)[] = []
const yieldChannel = new MessageChannel()

yieldChannel.port1.onmessage = () => {
  pendingYields.shift()?.()
}

function yieldToMainThread(): Promise<void> {
  return new Promise(resolve => {
    pendingYields.push(resolve)
    yieldChannel.port2.postMessage(undefined)
  })
}

function setPanelVisibility(visible: boolean): void {
  addons.getChannel().emit(PERF_EVENTS.PANEL_VISIBILITY, visible)
}

function nextAnimationFrame(): Promise<void> {
  return new Promise(resolve => {
    requestAnimationFrame(() => {
      resolve()
    })
  })
}

function nextIdlePeriod(): Promise<void> {
  return new Promise(resolve => {
    if (typeof requestIdleCallback === 'function') {
      requestIdleCallback(() => {
        resolve()
      })
    } else {
      setTimeout(resolve, 0)
    }
  })
}

function createMaxAttributionPayload(): PerformanceMetrics {
  const longUrl = `/assets/${'x'.repeat(480)}.js`
  const rect = {x: 10, y: 20, width: 300, height: 200}

  return {
    ...DEFAULT_METRICS,
    layoutShiftAttribution: Array.from({length: ATTRIBUTION_ENTRY_LIMIT}, (_, entryIndex) => ({
      startTime: entryIndex,
      score: 0.01,
      sources: Array.from({length: ATTRIBUTION_SOURCE_LIMIT}, (_, sourceIndex) => ({
        selector: `#layout-shift-source-${String(entryIndex)}-${String(sourceIndex)}`,
        previousRect: rect,
        currentRect: {...rect, x: rect.x + sourceIndex + 1},
      })),
    })),
    scriptResourceCount: ATTRIBUTION_ENTRY_LIMIT,
    scriptResources: Array.from({length: ATTRIBUTION_ENTRY_LIMIT}, (_, index) => ({
      url: longUrl,
      initiatorType: 'script',
      startTime: index,
      duration: index + 1,
    })),
    elementTimingCount: ATTRIBUTION_ENTRY_LIMIT,
    elementTimings: Array.from({length: ATTRIBUTION_ENTRY_LIMIT}, (_, index) => ({
      identifier: `element-${String(index)}`,
      renderTime: index + 1,
      rawRenderTime: index + 101,
      loadTime: index,
      rawLoadTime: index + 100,
      selector: `#element-${String(index)}`,
      tagName: 'img',
      url: longUrl,
    })),
  }
}

async function runTelemetryProbe(): Promise<void> {
  const telemetry = new OverheadTelemetry()
  const container = document.createElement('div')
  document.body.appendChild(container)
  const core = new PerformanceMonitorCore('benchmark-telemetry', {overheadTelemetry: telemetry})

  try {
    core.start()
    core.observeContainer(container)
    setPanelVisibility(true)

    const fragment = document.createDocumentFragment()
    for (let index = 0; index < DOM_ROW_COUNT; index++) {
      const row = document.createElement('div')
      row.style.willChange = index % 4 === 0 ? 'transform' : 'auto'
      row.textContent = `Telemetry row ${String(index)}`
      fragment.appendChild(row)
    }
    container.replaceChildren(fragment)
    window.dispatchEvent(new PointerEvent('pointermove'))

    await yieldToMainThread()
    await nextAnimationFrame()
    await nextAnimationFrame()
    await nextIdlePeriod()
    await nextIdlePeriod()
    addons.getChannel().emit(PERF_EVENTS.REQUEST_METRICS)
  } finally {
    core.stop()
    container.remove()
  }

  console.info('OVERHEAD_TELEMETRY_SNAPSHOT', JSON.stringify(telemetry.snapshot()))
}

function createLifecycleBenchmark(state: LifecycleState): () => void {
  return () => {
    const container = document.createElement('div')
    document.body.appendChild(container)

    if (state !== 'addon disabled') {
      const core = new PerformanceMonitorCore('benchmark-lifecycle')
      core.start()
      core.observeContainer(container)
      if (state === 'panel visible') setPanelVisibility(true)
      core.stop()
    }

    container.remove()
  }
}

function createDomWorkload(state: LifecycleState): WorkloadHarness {
  let container: HTMLDivElement | null = null
  let core: PerformanceMonitorCore | null = null
  let revision = 0

  return {
    async run() {
      if (!container) throw new Error('DOM benchmark ran before setup')

      revision += 1
      const fragment = document.createDocumentFragment()

      for (let index = 0; index < DOM_ROW_COUNT; index += 1) {
        const row = document.createElement('div')
        row.className = 'benchmark-row'
        row.style.transform = `translateX(${String((revision + index) % 4)}px)`
        row.textContent = `Row ${String(index)}: revision ${String(revision)}`
        fragment.appendChild(row)
      }

      container.replaceChildren(fragment)
      container.style.paddingLeft = `${String(revision % 3)}px`
      container.offsetHeight.valueOf()
      await yieldToMainThread()
    },
    options: {
      ...BASE_OPTIONS,
      setup() {
        revision = 0
        container = document.createElement('div')
        container.dataset.benchmarkRoot = 'raw-dom'
        document.body.appendChild(container)

        if (state !== 'addon disabled') {
          core = new PerformanceMonitorCore('benchmark-dom')
          core.start()
          core.observeContainer(container)
          if (state === 'panel visible') setPanelVisibility(true)
        }
      },
      teardown() {
        core?.stop()
        core = null
        container?.remove()
        container = null
      },
    },
  }
}

function ReactWorkload({revision}: {revision: number}) {
  return (
    <section data-revision={revision}>
      {Array.from({length: REACT_ROW_COUNT}, (_, index) => (
        <article key={index} style={{transform: `translateX(${String((revision + index) % 4)}px)`}}>
          Row {index}: revision {revision}
        </article>
      ))}
    </section>
  )
}

function createReactWorkload(state: LifecycleState): WorkloadHarness {
  let container: HTMLDivElement | null = null
  let root: Root | null = null
  let revision = 0

  const storyContext = {
    id: 'benchmark-react',
    parameters: {},
  } as Parameters<typeof withReactProfiler>[1]

  const Story = () => <ReactWorkload revision={revision} />

  const render = () => {
    if (!root) throw new Error('React benchmark ran before setup')
    const currentRoot = root

    flushSync(() => {
      currentRoot.render(
        state === 'addon disabled' ? (
          <Story />
        ) : (
          (withPerformanceMonitor(() => withReactProfiler(Story, storyContext), storyContext) as ReactNode)
        ),
      )
    })
  }

  return {
    async run() {
      revision += 1
      render()
      await yieldToMainThread()
    },
    options: {
      ...BASE_OPTIONS,
      setup() {
        revision = 0
        container = document.createElement('div')
        container.id = 'storybook-root'
        container.dataset.benchmarkRoot = 'react'
        document.body.appendChild(container)
        root = createRoot(container)
        render()
        if (state === 'panel visible') setPanelVisibility(true)
      },
      teardown() {
        setActiveCore(null)
        if (root) {
          const currentRoot = root
          flushSync(() => {
            currentRoot.unmount()
          })
        }
        root = null
        container?.remove()
        container = null
      },
    },
  }
}

describe('preview lifecycle startup and teardown', () => {
  for (const state of LIFECYCLE_STATES) {
    test(state, async ({bench}) => {
      await bench(state, createLifecycleBenchmark(state)).run(BASE_OPTIONS)
    })
  }
})

describe('raw DOM mutation workload', () => {
  for (const state of LIFECYCLE_STATES) {
    test(state, async ({bench}) => {
      const workload = createDomWorkload(state)
      await bench(state, workload.run).run(workload.options)
    })
  }
})

describe('React commit workload', () => {
  for (const state of LIFECYCLE_STATES) {
    test(state, async ({bench}) => {
      const workload = createReactWorkload(state)
      await bench(state, workload.run).run(workload.options)
    })
  }
})

describe('maximum attribution payload', () => {
  const payload = createMaxAttributionPayload()

  test('serialization', async ({bench}) => {
    await bench('bounded attribution payload', () => JSON.stringify(payload)).run(BASE_OPTIONS)
  })
})

beforeAll(() => {
  vi.stubGlobal('__STORYBOOK_PREVIEW__', {})
})

afterAll(async () => {
  await runTelemetryProbe()
  const payloadTelemetry = new OverheadTelemetry()
  payloadTelemetry.measureSerialization(createMaxAttributionPayload())
  console.info('MAX_ATTRIBUTION_PAYLOAD_TELEMETRY', JSON.stringify(payloadTelemetry.snapshot().serialization))
  vi.unstubAllGlobals()
})
