# @github-ui/storybook-addon-performance-panel

A Storybook addon that provides real-time performance monitoring for stories. It displays comprehensive metrics including frame timing, input responsiveness, memory usage, React profiling, and more.

## Installation

Requires Storybook 11+ (`^11.0.0`), Node 24+, and **React 18+ or 19+** (`^18 || ^19`) when using `./react`.

### Non-React projects (default)

The default entry works with HTML, Vue, Svelte, Web Components, and any other Storybook framework with no React dependency. It collects all browser-level metrics and hides the React Performance section in the panel.

```ts
// .storybook/main.ts
const config = {
  addons: ['@github-ui/storybook-addon-performance-panel'],
}
```

Register its preview annotations for CSF Next type safety:

```ts
// .storybook/preview.ts
import addonPerformancePanel from '@github-ui/storybook-addon-performance-panel'
import {definePreview} from '@storybook/html-vite'

export default definePreview({
  addons: [addonPerformancePanel()],
})
```

### React projects

Use the `./react` subpath to include React Profiler metrics alongside browser metrics:

```ts
// .storybook/main.ts
const config = {
  addons: ['@github-ui/storybook-addon-performance-panel/react'],
}
```

```ts
// .storybook/preview.ts
import addonPerformancePanel from '@github-ui/storybook-addon-performance-panel/react'
import {definePreview} from '@storybook/react-vite'

export default definePreview({
  addons: [addonPerformancePanel()],
})
```

> Note: `@github-ui/storybook-addon-performance-panel/universal` remains in v2 as a deprecated alias to the default entry.

The preset registers the panel and applies the performance monitoring decorator globally.

## Usage

The performance monitor decorator is applied globally when the addon is added to `.storybook/main.ts`, so all stories automatically have performance monitoring enabled. The metrics panel appears as a "⚡ Performance" tab at the bottom of Storybook.

### View Mode Behavior

The performance panel automatically detects the Storybook view mode:

- **Story/Canvas view**: Full performance metrics are collected and displayed
- **Docs view**: A message is shown indicating that metrics are optimized for Canvas view, since docs mode renders stories in iframes which affects timing accuracy

## Headless CI, Vitest Reporting & MCP / AI Agent Collection (Experimental)

> **Experimental:** The `./test` helpers, report schema, `parameters.performancePanel` reporting options, browser bridge (`window.__STORYBOOK_PERFORMANCE__`), and `/__performance-panel/report` dev-server endpoint are experimental and may change in v2.x minor releases as Storybook's MCP and Open Services APIs mature.

You can collect structured performance metrics and reports without opening the manager UI:

**Requirements:**

- **Real browser required:** headless collection (`./test` and `afterEach`) requires a real browser runner (for example `@storybook/addon-vitest` with `@vitest/browser-playwright` and Playwright browsers, or Playwright directly). Simulated DOM environments (`jsdom`, `happy-dom`) do not provide real `PerformanceObserver`, layout, paint, or `requestAnimationFrame` timing.
- **Chromium for full CI budgets:** LoAF, CLS, Long Tasks, Element Timing, and memory metrics require Chromium (Firefox and WebKit report those metrics as `0`, `null`, or `false`). Pass `--enable-precise-memory-info` to headless Chromium if you assert short-window `memoryDeltaMB` budgets.
- **Bring your own browser for `/__performance-panel/report`:** the addon has no Playwright runtime dependency and never launches a browser itself; a browser tab, Playwright MCP, or Chrome DevTools MCP must have the story open against `storybook dev`.

### Test helpers (`@github-ui/storybook-addon-performance-panel/test`)

```ts
import {
  disableHeadlessCollection,
  enableHeadlessCollection,
  evaluatePerformanceReport,
  getStoryMetrics,
  getStoryPerformanceReport,
  summarizePerformanceReport,
} from '@github-ui/storybook-addon-performance-panel/test'
```

Use `enableHeadlessCollection()` / `disableHeadlessCollection()` to control background collection in automated runs, `getStoryMetrics()` to read the current `StoryMetricsSnapshot` (`{ storyId, metrics, profilers }`), `getStoryPerformanceReport({ budgets })` to produce a v2 `PerformanceReport` (where programmatic `{ budgets }` shallow-merges over story `parameters.performancePanel.budgets`), `evaluatePerformanceReport()` to evaluate findings against default or custom budgets, `summarizePerformanceReport()` to strip bulky attribution payloads for compact LLM/MCP output, and `formatPerformanceFindings()` to format findings for logs or assertions. Reports include `measurement` metadata (`collecting`, `observedFrames`, `windowMs`, `frameBudget`) and return `status: 'insufficient-data'` instead of a false `'passed'` when collectors were not running, zero frames were observed, or a metric with an explicit budget could not be measured (unsupported browser API, no interactions or story container observed, or no React profiler data). Real warnings and errors still take precedence.

### Storybook 11 `afterEach` reporting and Vitest

When headless collection is active or a story sets `parameters: { performancePanel: { report: true } }`, the addon waits for 2 animation frames (plus optional `parameters.performancePanel.settleMs`) and attaches a structured v2 `PerformanceReport` during Storybook 11's `afterEach` hook via:

```ts
context.reporting.addReport({
  type: 'performance',
  version: 2,
  result,
  status,
})
```

`@storybook/addon-vitest` captures these reports under `task.meta.reports`. Customize per-story or global thresholds with `parameters.performancePanel.budgets` (either a numeric hard error threshold or `{ warning, error }`; warning-only overrides above a metric's default error bound disable the error tier for that metric) and set `failOnError: true` to throw on error-threshold findings in headless / portable-story test runs (without crashing interactive `storybook dev`) so CI pipelines and `@storybook/addon-mcp` `test-run` surface performance regressions. Outside a live Storybook Preview runtime (such as `@storybook/addon-vitest` or portable stories in Vitest, Jest, or Playwright CT), when neither `report: true` nor `enableHeadlessCollection()` is enabled before render (e.g. in `beforeEach` or test setup), both `withPerformanceMonitor` and `withReactProfiler` take a zero-cost no-op path so the addon can remain registered in `.storybook/main.ts` without per-story overhead.

### Browser bridge for Playwright MCP and Chrome DevTools MCP

The preview iframe exposes `window.__STORYBOOK_PERFORMANCE__` with:

- `getReport(options?)`: returns a structured v2 `PerformanceReport | null` (accepts optional `{ budgets }`, shallow-merged over story `parameters.performancePanel.budgets`)
- `getSummaryReport(options?)`: returns a compact `PerformanceReportSummary | null` omitting bulky attribution arrays and `commitLagHistory` (accepts optional `{ budgets }`, shallow-merged over story `parameters.performancePanel.budgets`)
- `getMetrics()`: returns the latest `StoryMetricsSnapshot | null` (`{ storyId, metrics, profilers }`)
- `enableHeadlessCollection()` / `disableHeadlessCollection()`: toggles headless collection in the browser session

### Dev-server HTTP JSON bridge for live MCP / agent tooling

`/__performance-panel/report` is an HTTP JSON bridge exposed by Storybook's dev server for MCP tools and AI agents (it is not an MCP Streamable HTTP server itself). While the Storybook dev server is running, request:

```
GET /__performance-panel/report
GET /__performance-panel/report?collectMs=1000&timeout=5000&storyId=components-button--primary&detail=summary
GET /__performance-panel/report?reset=1   # requires the X-Performance-Panel-Reset: 1 header
```

For example: `curl -H 'X-Performance-Panel-Reset: 1' 'http://localhost:6006/__performance-panel/report?reset=1'`.

Query parameters:

- `collectMs` (`0..5000`, default `0`): collect metrics for a measurement window before evaluating the report
- `timeout` (`100..10000`, default `2000`): maximum wait time in addition to `collectMs`
- `reset` (`1` or `true`): reset accumulated metrics before collecting/evaluating; requires the `X-Performance-Panel-Reset: 1` request header (any header-name case)
- `storyId`: target a specific open preview tab matching the given story ID
- `detail` (`full` | `summary`, default `full`): pass `summary` to omit bulky attribution arrays and `commitLagHistory`

HTTP status codes:

- `200`: evaluated v2 `PerformanceReport` or `PerformanceReportSummary` JSON (check `status` for `'passed' | 'warning' | 'failed' | 'insufficient-data'`)
- `403`: cross-site or same-site browser request blocked (`Sec-Fetch-Site: cross-site` or `same-site`; `same-origin`, `none`, and headerless CLI/MCP clients are allowed), or `reset` was requested without the `X-Performance-Panel-Reset: 1` header (`reason: 'reset-header-required'`; the custom header forces browsers to preflight, so web pages cannot reset metrics even when the browser omits `Sec-Fetch-Site`)
- `404`: no monitored story is currently active in preview, or the requested `?storyId=` is not active in preview (`reason: 'story-mismatch'`); returned when the request deadline (`timeout` + `collectMs`) elapses so a slower tab can still answer
- `409`: the story changed (`reason: 'story-changed'`) or collection was reset (`reason: 'collection-reset'`) while collecting a windowed report
- `429`: too many concurrent report requests are already in flight
- `503`: server channel unavailable, no preview tab is connected, or timed out waiting for preview response

## Migrating from v1

1. Upgrade to Storybook 11+ (`^11.0.0`) and Node 24+.
2. React projects: switch `.storybook/main.ts` and `.storybook/preview.ts` imports from `@github-ui/storybook-addon-performance-panel` to `@github-ui/storybook-addon-performance-panel/react`. Non-React projects can switch from `@github-ui/storybook-addon-performance-panel/universal` to `@github-ui/storybook-addon-performance-panel` (`./universal` remains as a silent alias in v2).
3. Replace hardcoded `'primer-performance-monitor/panel'` panel IDs with `'storybook-addon-performance-panel/panel'` (or import `PANEL_ID` / `ADDON_ID`).
4. Remove imports from `@github-ui/storybook-addon-performance-panel/components` (`PerformanceProvider`, `ProfiledComponent`, `ReactProfilerWrapper`); use `@github-ui/storybook-addon-performance-panel/react` (`withReactProfiler`) instead.
5. Update removed v1 metric names and drop removed placeholders:
   - `droppedFrames` -> `inferredDroppedFrames`
   - `paintTime` -> `pointerFrameInterval`
   - `maxPaintTime` -> `maxPointerFrameInterval`
   - `paintCount` -> `initialPaintMilestones`
   - `paintJitter` -> `pointerFrameJitter`
   - `domMutationsPerFrame` -> `domMutationsPerSecond`
   - `scriptEvalTime` -> `scriptResourceLoadTime`
   - `compositorLayers` -> `layerPromotionCandidates`
   - Removed: `forcedReflowCount`, `eventListenerCount`, `observerCount`
6. Remove checks on `MetricProvenance` `'unsupported'` and `MetricQuality` `'unavailable'`, which are no longer part of those types. Use the `*Supported` flags (`loafSupported`, `eventTimingSupported`, `elementTimingSupported`, `longTaskSupported`, `layoutShiftSupported`) or `null` values to detect unsupported metrics.

## Architecture

The addon consists of two main parts:

```
┌─────────────────────────────────────────────────────────────────────────┐
│ Preview Iframe (Decorators)                                             │
│  ┌────────────────────────────────┐    ┌──────────────────────────────┐ │
│  │ withPerformanceMonitor         │───▶│ PerformanceMonitorCore       │ │
│  │  └─ withReactProfiler (./react)│    │  • RAF loop (frame timing)   │ │
│  │      └─ Story                  │    │  • PerformanceObservers      │ │
│  └────────────────────────────────┘    │  • MutationObservers         │ │
│                                        │  • Event listeners           │ │
│                                        │  • React Profiler (./react)  │ │
│                                        └──────────────┬───────────────┘ │
│                                                       │                 │
│                                         channel.emit(METRICS_UPDATE)    │
└───────────────────────────────────────────────────────┼─────────────────┘
                                                        │
                                                        ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ Manager (Panel)                                                         │
│  ┌─────────────────────┐                                                │
│  │ PerformancePanel    │◀── useChannel(METRICS_UPDATE)                  │
│  │   └─MetricsSections │                                                │
│  └─────────────────────┘                                                │
└─────────────────────────────────────────────────────────────────────────┘
```

## Metrics Collected

### Frame Timing
- **FPS**: Frames per second (target: 60fps)
- **Frame Time**: Average observed RAF interval with a refresh-rate-aware frame budget
- **Inferred Drops**: Missed refresh opportunities inferred from the calibrated budget; inactive iframe gaps are excluded
- **Refresh Estimate**: Display refresh rate estimated from stable RAF intervals
- **Frame Jitter**: Sudden spikes in frame time vs baseline
- **Frame Stability**: Percentage indicating frame time consistency

### Input Responsiveness
- **Input Latency**: Time from pointer event to next animation frame
- **Pointer Frame Interval**: Time between the first and second animation frames scheduled after a pointer move (double-RAF heuristic, not paint duration)
- **INP**: Interaction to Next Paint via [Event Timing API](https://w3c.github.io/event-timing/) (Core Web Vital)
  - Uses `PerformanceObserver` with `event` entry type for accurate measurement
  - Calculated as p98 of worst interactions per Web Vitals spec
  - Includes breakdown: input delay, processing time, presentation delay
- **FID**: First Input Delay - latency of the very first interaction
- **Last Interaction**: Real-time details of most recent interaction (with Inspect button)
- **Slowest Interaction**: Details of worst interaction for debugging (with Inspect button)
  - Shows timing breakdown: `[wait Xms] → [js Xms] → [paint Xms]`
  - Click "Inspect" to highlight and scroll to the target element

### Main Thread Health
- **Long Tasks**: Tasks blocking main thread >50ms (via PerformanceObserver)
- **Total Blocking Time (TBT)**: Sum of (duration - 50ms) for all long tasks
- **Thrashing**: Style writes followed by long frames (forced sync layout)
- **DOM Churn**: Average DOM mutations normalized to a per-second rate

### Long Animation Frames (Chrome 123+)
- **LoAF Count**: Number of animation frames exceeding 50ms
- **Blocking Duration**: Total and longest blocking time from LoAFs
- **P95 Duration**: 95th percentile LoAF duration
- **Script Attribution**: Which scripts contributed to long frames
  - Source URL, function name, invoker type (event-listener, user-callback, etc.)
  - Forced style and layout duration for the frame and top script
  - Helps identify exactly which code caused slow frames

### Element Timing
- **Element Count**: Number of elements with `elementtiming` attribute tracked
- **Largest Render Time**: Slowest element to render (similar to LCP concept)
- **Individual Elements**: Render time for each tracked element
  - Preserves relative story timing, raw Performance Timeline timestamps, selectors, and resource URLs
  - Add `elementtiming="identifier"` attribute to elements you want to track
  - Useful for measuring when hero images, key content, or specific UI elements render
  - Only *timing‑eligible* elements produce entries. The browser will ignore arbitrary custom elements or nodes inside shadow DOM. Valid targets include images (`<img>`), SVG `<image>`s, videos with poster frames, elements with contentful `background-image`s, and text nodes. See the [Element Timing spec](https://w3c.github.io/paint-timing/#timing-eligible) for details.

### Layout Stability
- **CLS**: Cumulative Layout Shift score (Core Web Vital)
- **Shift Sources**: Bounded selectors and geometry for recent native layout-shift attribution
- **Forced Layout LoAFs**: Long animation frames with native forced style/layout attribution (Chrome/Edge)
- **Style Writes**: Inline style mutations observed via MutationObserver

### React Performance
- **Mount Count/Duration**: Initial render metrics from React Profiler
- **Slow Updates**: React updates exceeding 16ms frame budget
- **P95 Duration**: 95th percentile React update time
- **Render Cascades**: Nested updates during commit phase (setState in useLayoutEffect)

### Memory & Resources (Chrome only)
- **Heap Usage**: Current JS heap size
- **Memory Delta**: Change from baseline since last reset
- **GC Pressure**: Memory allocation rate (MB/s)
- **Document Paint Milestones**: Native first-paint and first-contentful-paint entries available from the current document's Performance Timeline (not component paint timings)
- **Script Resource Load Time**: Cumulative loading duration derived from script Resource Timing entries
- **Script Resource Attribution**: Bounded slowest-resource URLs, initiator types, relative start times, and durations
- **Layer-Promotion Candidates**: Elements matching CSS layer-promotion heuristics (not the browser's compositor layer count)

## Metric Thresholds

Metrics are color-coded based on Web Vitals standards:

| Status | Meaning |
|--------|---------|
| 🟢 Green | Good performance (meets targets) |
| 🟡 Yellow | Needs improvement (may cause issues) |
| 🔴 Red | Poor performance (likely causing issues) |

### Key Thresholds

| Metric | Good | Needs Work | Poor |
|--------|------|------------|------|
| FPS | ≥55 | 30-55 | <30 |
| Frame Time | ≤16.67ms | 16.67-32ms | >32ms |
| Input Latency | ≤16ms | 16-50ms | >50ms |
| INP | ≤200ms | 200-500ms | >500ms |
| CLS | <0.1 | 0.1-0.25 | >0.25 |
| TBT | <200ms | 200-600ms | >600ms |

## Package Exports

The addon follows [Storybook addon best practices](https://storybook.js.org/docs/addons/writing-presets) with the following entry points:

### Universal projects (default: HTML, Vue, Svelte, Web Components, etc.)

```typescript
// CSF factory entry (used in preview.ts with definePreview())
// Also exports ADDON_ID, PANEL_ID, withPerformanceMonitor, and types
import addonPerformancePanel from '@github-ui/storybook-addon-performance-panel'

// Preset (registers the manager panel; used in main.ts addons array)
import '@github-ui/storybook-addon-performance-panel/preset'

// Preview annotations (used internally by the preset)
import '@github-ui/storybook-addon-performance-panel/preview'

// Manager (registers the panel UI in Storybook's manager)
import '@github-ui/storybook-addon-performance-panel/manager'
```

The default entry collects all browser-level metrics (frame timing, CLS, INP, etc.) with no React dependency. The React Performance section is automatically hidden in the panel. The legacy `./universal`, `./universal/preset`, and `./universal/preview` subpaths remain in v2 as deprecated aliases to the default entry.

### React projects

Use the `./react` subpath to include React Profiler metrics (`withReactProfiler` in addition to universal exports):

```typescript
// CSF factory entry (used in preview.ts with definePreview())
// Also exports ADDON_ID, PANEL_ID, withReactProfiler, and universal exports
import addonPerformancePanel from '@github-ui/storybook-addon-performance-panel/react'

// Preset (registers the manager panel and React preview entry in main.ts)
import '@github-ui/storybook-addon-performance-panel/react/preset'

// Preview annotations (used internally by the React preset)
import '@github-ui/storybook-addon-performance-panel/react/preview'
```

### Headless & test helpers

```typescript
import {
  disableHeadlessCollection,
  enableHeadlessCollection,
  evaluatePerformanceReport,
  getStoryMetrics,
  getStoryPerformanceReport,
} from '@github-ui/storybook-addon-performance-panel/test'
```

### Addon & panel IDs

`ADDON_ID` (`'storybook-addon-performance-panel'`) and `PANEL_ID` (`'storybook-addon-performance-panel/panel'`) are exported from both `.` and `./react`.

### Metric contract metadata

Every public metric has static metadata describing its source, confidence, and unit:

```typescript
import {PERFORMANCE_METRIC_METADATA} from '@github-ui/storybook-addon-performance-panel'

const {provenance, quality, unit} = PERFORMANCE_METRIC_METADATA.pointerFrameInterval
// {provenance: 'heuristic', quality: 'low', unit: 'milliseconds'}
```

Quality is `high` for direct or deterministic signals, `medium` for sampled or browser-limited values, and `low` for heuristic proxies. This metadata is invariant and is not repeated in live channel payloads.

## Collection Lifecycle

Browser performance collection runs automatically while the Performance panel is selected. Closing the panel disconnects browser collectors, DOM observers, and live-update timers to minimize background overhead. Reopening the panel resumes collection without clearing the metrics already gathered for the current story. React Profiler callbacks remain attached so mount and render history is not lost before the panel opens.

DOM mutation observation and layer-promotion scans are scoped to the active story root. Layer checks are split into bounded idle-callback chunks, pointer samples share one cancellable RAF pipeline, and collection does not patch DOM or CSS prototypes.

Use the reset button to clear accumulated metrics, or set `parameters.performancePanel.disable` to `true` to disable the addon for a story.

## Collectors

The addon uses modular collector classes for metrics gathering. Each collector uses the most accurate available API for its metrics.

**See [collectors/README.md](./collectors/README.md) for detailed documentation on:**
- Collection methods (optimal vs heuristic)
- Browser APIs used
- Accuracy and limitations
- Browser compatibility

| Collector | Method | Type |
|-----------|--------|------|
| `FrameTimingCollector` | `requestAnimationFrame` loop | Heuristic |
| `InputCollector` | Event Timing API (`PerformanceObserver`) | **Optimal** |
| `MainThreadCollector` | Long Tasks API (`PerformanceObserver`) | **Optimal** |
| `LongAnimationFrameCollector` | LoAF API (`PerformanceObserver`) | **Optimal** |
| `LayoutShiftCollector` | Layout Instability API (`PerformanceObserver`) | **Optimal** |
| `MemoryCollector` | `performance.memory` | **Optimal** |
| `PaintCollector` | Paint + Resource Timing APIs, CSS heuristic | Mixed |
| `StyleMutationCollector` | `MutationObserver` | Heuristic |
| `ReactProfilerCollector` | React Profiler API | **Optimal** |

## Browser Compatibility

- **Chrome/Edge**: Full support including memory metrics and LoAF (123+)
- **Firefox/Safari**: Most metrics supported, memory API and LoAF unavailable
- **Memory API**: Requires `performance.memory` (Chrome-only)
- **Long Animation Frames**: Requires Chrome 123+ or Edge 123+
- **Layer-Promotion Candidates**: CSS heuristic available in all supported browsers; not a compositor-layer measurement

## Development

```bash
# Run tests
npm test -w @github-ui/storybook-addon-performance-panel

# Type check
npm run tsc -w @github-ui/storybook-addon-performance-panel

# Lint
npm run lint -w @github-ui/storybook-addon-performance-panel

# Write a candidate benchmark without replacing the saved local baseline
cd packages/storybook-addon-performance-panel
../../node_modules/.bin/vitest bench --config vitest.benchmark.config.ts --reporter=default --reporter=json --outputFile.json=.overhead-current.json
npm run benchmark:compare -- .overhead-current.json
rm .overhead-current.json
```

The benchmark also measures a fully populated bounded-attribution payload and prints `OVERHEAD_TELEMETRY_SNAPSHOT` and `MAX_ATTRIBUTION_PAYLOAD_TELEMETRY` after timed samples complete. They report collector callback timing, `computeMetrics()` timing, serialization duration and bytes, scan counts, and current/peak pending work. This telemetry is opt-in benchmark instrumentation and is not part of `PerformanceMetrics` or live addon payloads.

## Related Files

- [decorators/universal.ts](./decorators/universal.ts) - Universal `withPerformanceMonitor` decorator
- [decorators/react.tsx](./decorators/react.tsx) - React `withReactProfiler` decorator
- [core/preview-core.ts](./core/preview-core.ts) - `PerformanceMonitorCore` preview collection engine
- [core/performance-types.ts](./core/performance-types.ts) - Shared types and constants
- [performance-panel.tsx](./performance-panel.tsx) - UI panel in manager
- [collectors/](./collectors/) - Modular metric collector classes

---

## Interpreting Metrics & Troubleshooting

This section provides guidance on how to analyze performance issues using the metrics panel.

### Quick Health Check

Start by scanning these key indicators:

| Check | What to Look For |
|-------|------------------|
| **FPS** | Should be 55-60. Sustained drops indicate rendering issues |
| **INP** | Should be <200ms. High values mean slow user interactions |
| **Long Tasks** | Should be 0-1. More than 5 indicates main thread blocking |
| **CLS** | Should be 0. Any value suggests layout instability |
| **Slow Updates** | Should be 0. Non-zero means React renders exceeding frame budget |

### Common Performance Patterns

#### 🐌 Slow Initial Load / Mount

**Symptoms:**
- High `Mount Duration` (>100ms)
- Long Tasks spike on story change
- High TBT during load

**Where to Look:**
1. Check `Mount Duration` in React section
2. Look at `Long Tasks` count and `Longest Task` duration
3. Review script requests in the Network panel and the derived `scriptResourceLoadTime` metric

**Common Causes:**
- Heavy component initialization
- Synchronous data fetching
- Large bundle imports
- Complex initial render tree

**Fixes:**
- Lazy load heavy dependencies
- Use `React.lazy()` for code splitting
- Defer non-critical initialization
- Memoize expensive computations

---

#### 🎢 Janky Scrolling / Animations

**Symptoms:**
- FPS drops below 55
- High `Frame Time` (>16.7ms)
- `Inferred Drops` increasing
- `Frame Jitter` spikes

**Where to Look:**
1. Watch FPS sparkline during interaction
2. Check `Frame Stability` percentage
3. Look for `Thrashing` score increases

**Common Causes:**
- Layout thrashing (read/write cycles)
- Expensive scroll handlers
- Non-composited animations
- Large DOM mutations during scroll

**Fixes:**
- Use `transform` and `opacity` for animations (GPU-accelerated)
- Debounce/throttle scroll handlers
- Use `will-change` sparingly for animation targets
- Batch DOM reads before writes

---

#### ⏳ Slow Click/Keyboard Response

**Symptoms:**
- High `INP` (>200ms)
- `Input Latency` spikes
- `Last Interaction` shows high duration
- Event timing breakdown shows delays

**Where to Look:**
1. Click the "Inspect" button on slowest interaction
2. Review timing breakdown: `[wait Xms] → [js Xms] → [paint Xms]`
3. Check `Input Jitter` for inconsistency

**Interpreting Timing Breakdown:**
- **Wait (input delay)**: Time before JS starts processing. High values indicate blocked main thread.
- **JS (processing time)**: Time in event handlers. High values indicate expensive handlers.
- **Paint (presentation delay)**: Time from handler end to visual update. High values indicate expensive rendering.

**Common Causes by Phase:**
| Phase | If High... | Common Causes |
|-------|------------|---------------|
| Wait | Main thread blocked | Long tasks, heavy computation before click |
| JS | Expensive handler | Complex state updates, sync operations |
| Paint | Expensive render | Large DOM changes, layout recalculation |

**Fixes:**
- Break up long tasks with `scheduler.yield()` or `setTimeout`
- Move expensive work to Web Workers
- Virtualize long lists
- Optimize React render paths (memoization, selective updates)

---

#### 📦 Layout Shifts (CLS)

**Symptoms:**
- `CLS` score >0
- `Layout Shift Count` increasing
- Visual elements jumping around

**Where to Look:**
1. Watch CLS during interactions
2. Note the shift count to identify frequency
3. Check if shifts correlate with data loading

**Common Causes:**
- Images without explicit dimensions
- Dynamically injected content
- Font loading (FOUT/FOIT)
- Ads or embeds loading
- Skeleton placeholders with wrong sizes

**Fixes:**
- Always set `width`/`height` or `aspect-ratio` on images/videos
- Reserve space for dynamic content with min-height
- Use `font-display: optional` or preload fonts
- Prefer transforms over layout-affecting properties for animations

---

#### 🔄 React Re-render Issues

**Symptoms:**
- High `Slow Updates` count
- `P95 Duration` exceeding 16ms
- `Render Cascades` > 0
- High `Post-Mount Update Count`

**Where to Look:**
1. Check `Slow Updates` and `P95 Duration`
2. Look for `Render Cascades` (indicates useLayoutEffect issues)
3. Compare `Mount Count` vs `Post-Mount Update Count`

**Interpreting React Metrics:**
- **Slow Updates**: Updates taking >16ms. Even 1 is problematic.
- **P95 Duration**: 95th percentile. Shows worst-case user experience.
- **Render Cascades**: setState during commit phase. Very expensive!

**Common Causes:**
- Missing `useMemo`/`useCallback` on expensive values
- Prop drilling causing subtree re-renders
- `useLayoutEffect` triggering synchronous re-renders
- Context providers with unstable values
- Effect dependencies causing infinite loops

**Fixes:**
- Use React DevTools Profiler to identify slow components
- Add `React.memo()` to pure components
- Memoize context values and callbacks
- Split contexts to reduce subscriber scope
- Move state closer to where it's used

---

#### 🔥 Forced Style & Layout (Layout Thrashing)

**Symptoms:**
- `Forced Layout LoAFs` count >0
- `Forced Style / Layout` duration appears on the worst LoAF
- `Thrashing` score increasing
- FPS drops during interactions

**Where to Look:**
1. Check `Forced Layout LoAFs` and the worst LoAF attribution
2. Look for `Thrashing` correlation with long frames
3. Review `Style Writes` frequency

**What Causes Forced Reflow:**
Reading layout properties after writing styles forces synchronous layout calculation:

```javascript
// ❌ BAD: Causes forced reflow
element.style.width = '100px'
const height = element.offsetHeight  // Forces layout!
element.style.height = height + 'px'

// ✅ GOOD: Batch reads, then writes
const height = element.offsetHeight  // Read first
element.style.width = '100px'        // Write after
element.style.height = height + 'px'
```

**Layout-triggering Properties:**
- `offsetTop/Left/Width/Height`
- `scrollTop/Left/Width/Height`
- `clientTop/Left/Width/Height`
- `getComputedStyle()`
- `getBoundingClientRect()`

**Fixes:**
- Batch all DOM reads before any writes
- Use `requestAnimationFrame` to defer layout-affecting work
- Cache layout values when possible
- Use CSS transforms instead of top/left

---

#### 💾 Memory Issues

**Symptoms:**
- `Memory Delta` growing steadily
- `GC Pressure` >1 MB/s
- `Peak Memory` keeps increasing after reset

**Where to Look:**
1. Watch `Memory Delta` trend over time
2. Check `GC Pressure` for allocation rate
3. Compare `Heap Usage` before/after interactions

**Common Causes:**
- Event listeners not cleaned up
- Closures holding references
- Growing arrays/caches without limits
- Detached DOM nodes
- Unsubscribed observables/subscriptions

**Fixes:**
- Use React's cleanup functions in useEffect
- Implement LRU caches with size limits
- Use WeakMap/WeakSet for object references
- Profile with Chrome DevTools Memory tab

---

### Debugging Workflow

#### Step 1: Baseline
1. Open story in isolation
2. Click Reset (🔄) to clear metrics
3. Wait 2-3 seconds for metrics to stabilize
4. Note baseline FPS, memory, and any initial issues

#### Step 2: Interact
1. Perform the problematic interaction slowly
2. Watch metrics change in real-time
3. Note which metrics spike or degrade

#### Step 3: Identify
1. Check the "worst" metric indicator
2. Use the timing breakdown for input issues
3. Click "Inspect" to highlight slow interaction targets
4. Cross-reference with React DevTools if needed

#### Step 4: Fix & Verify
1. Make changes to address the identified issue
2. Reset metrics again
3. Repeat the interaction
4. Confirm metrics improved

### Metric Correlations

Use these correlations to triangulate issues:

| If you see... | Also check... | Likely cause |
|---------------|---------------|--------------|
| Low FPS + High Long Tasks | TBT, Longest Task | Heavy JS execution |
| Low FPS + High Style Writes | Thrashing, Forced Layout LoAFs | Layout thrashing |
| High INP + High Wait phase | Long Tasks | Blocked main thread |
| High INP + High JS phase | Slow Updates, P95 | Expensive handlers |
| High INP + High Paint phase | CLS, DOM Churn | Expensive rendering |
| High CLS + DOM Churn | Style Writes | Dynamic content |
| Rising Memory + High DOM Elements | DOM Churn | DOM leak |
| Render Cascades > 0 | Slow Updates | useLayoutEffect issues |

### Browser-Specific Notes

**Chrome/Edge (recommended for debugging):**
- Full metric support including memory
- INP via Event Timing API
- Best for initial investigation

**Firefox/Safari:**
- No memory metrics
- No Event Timing API (INP shows "N/A")
- Use for cross-browser validation after Chrome debugging
