# @github-ui/storybook-addon-performance-panel

A [Storybook](https://storybook.js.org) addon that provides real-time performance monitoring for stories. It displays comprehensive metrics including frame timing, input responsiveness, memory usage, React profiling, and more.

<img width="1276" alt="Performance panel showing all metric sections in Storybook" src="https://github.com/github/storybook-addon-performance-panel/raw/main/packages/website/app/assets/panel-overview.webp" />

## Quick Start

Requires Storybook 11+ (`^11.0.0`), Node 24+, and **React 18+ or 19+** (`^18 || ^19`) when using `./react`.

### Non-React projects (default: HTML, Vue, Svelte, Web Components, etc.)

The default entry has no React dependency and collects all browser-level metrics (frame timing, CLS, INP, LoAF, memory, etc.). The React Performance section is hidden automatically in the panel.

```ts
// .storybook/main.ts
const config = {
  addons: ['@github-ui/storybook-addon-performance-panel'],
}
```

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

The performance panel appears as a "⚡ Performance" tab at the bottom of Storybook.

## Headless CI, Vitest Reporting & MCP / AI Agent Collection (Experimental)

> **Experimental:** The `./test` helpers, report schema, `parameters.performancePanel` reporting options, browser bridge (`window.__STORYBOOK_PERFORMANCE__`), and `/__performance-panel/report` dev-server endpoint are experimental and may change in v2.x minor releases as Storybook's MCP and Open Services APIs mature.

Performance data can be collected without opening the manager panel for CI, Vitest runs, and MCP/AI agents:

- **Test helpers (`@github-ui/storybook-addon-performance-panel/test`)**: Use `enableHeadlessCollection`, `disableHeadlessCollection`, `getStoryMetrics` (returns `StoryMetricsSnapshot | null`), `getStoryPerformanceReport`, `evaluatePerformanceReport`, `summarizePerformanceReport`, and `formatPerformanceFindings` in story tests. Pass `{ budgets }` to override per-metric warning/error thresholds (shallow-merged over story `parameters.performancePanel.budgets`; warning-only overrides above a metric's default error bound disable its error tier). Reports include a `measurement` object (`collecting`, `observedFrames`, `windowMs`, `frameBudget`) and return `status: 'insufficient-data'` when collectors were not running, zero frames were observed, or a metric with an explicit budget could not be measured (unsupported browser API, no interactions or story container observed, or no React profiler data).
- **Storybook 11 `afterEach` reporting**: When headless collection or `parameters: { performancePanel: { report: true } }` is enabled, the addon waits for 2 animation frames (plus optional `settleMs`) and attaches a structured v2 `PerformanceReport` via `context.reporting.addReport({ type: 'performance', version: 2, result, status })` (captured in `@storybook/addon-vitest` `task.meta.reports`). Configure per-story thresholds via `parameters: { performancePanel: { budgets: { ... } } }` and set `failOnError: true` to fail stories on error-threshold findings in headless / portable-story test runs (without crashing interactive `storybook dev`) so CI and `@storybook/addon-mcp` `test-run` surface regressions. Outside a live Storybook Preview runtime (such as `@storybook/addon-vitest` or portable stories in Vitest, Jest, or Playwright CT), when neither `report: true` nor `enableHeadlessCollection()` is enabled before render (e.g. in `beforeEach` or test setup), the preview decorators take a zero-cost no-op path so the addon can stay registered in `.storybook/main.ts` without per-story overhead.
- **Browser bridge**: `window.__STORYBOOK_PERFORMANCE__` exposes `getReport(options?)`, `getSummaryReport(options?)`, `getMetrics()` (returns `StoryMetricsSnapshot | null`), `enableHeadlessCollection()`, and `disableHeadlessCollection()` for Playwright MCP and Chrome DevTools MCP.
- **Dev-server HTTP JSON bridge**: Query `GET /__performance-panel/report` (an HTTP JSON endpoint for MCP/agent tooling, not an MCP Streamable HTTP server itself) on the running Storybook dev server with optional `?collectMs=<ms>&timeout=<ms>&reset=1&storyId=<id>&detail=summary|full` to fetch a live report over Storybook's server channel. Responds with `200` (full or compact summary report JSON), `403` (blocked for `Sec-Fetch-Site: cross-site` or `same-site` browser requests; same-origin and headerless CLI/MCP clients allowed), `404` (no monitored story active), `409` (story changed or collection reset mid-window), `429` (too many concurrent in-flight requests), or `503` (channel unavailable or timed out).

**Requirements:**

- **Real browser required:** headless collection (`./test` and `afterEach`) requires a real browser runner (for example `@storybook/addon-vitest` with `@vitest/browser-playwright` and Playwright browsers, or Playwright directly). Simulated DOM environments (`jsdom`, `happy-dom`) do not provide real `PerformanceObserver`, layout, paint, or `requestAnimationFrame` timing.
- **Chromium for full CI budgets:** LoAF, CLS, Long Tasks, Element Timing, and memory metrics require Chromium (Firefox and WebKit report those metrics as `0`, `null`, or `false`). Pass `--enable-precise-memory-info` to headless Chromium if you assert short-window `memoryDeltaMB` budgets.
- **Bring your own browser for `/__performance-panel/report`:** the addon has no Playwright runtime dependency and never launches a browser itself; a browser tab, Playwright MCP, or Chrome DevTools MCP must have the story open against `storybook dev`.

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

## Project Structure

This is an npm workspaces monorepo:

| Package | Description |
|---------|-------------|
| [packages/storybook-addon-performance-panel](./packages/storybook-addon-performance-panel) | The addon: collectors, panel UI, and types |
| [packages/examples-react](./packages/examples-react) | React docs storybook (`@storybook/react-vite`) |
| [packages/examples-html](./packages/examples-html) | HTML docs storybook (`@storybook/html-vite`) |
| [packages/storybook-config](./packages/storybook-config) | Shared storybook config (theming, features, Vite helpers) |
| [packages/website](./packages/website) | Documentation site (TanStack Start + MDX) |

## Documentation

See the [addon README](./packages/storybook-addon-performance-panel/README.md) for full documentation including:

- Architecture and how the addon works
- All metrics collected (frame timing, input, main thread, LoAF, CLS, React, memory)
- Metric thresholds and color coding
- Browser compatibility
- Interpreting metrics and troubleshooting guide

## Development

```bash
npm install          # Install dependencies
npm run build        # Build the addon
npm test             # Run tests
npm run lint         # Lint
npm run tsc          # Type check
npm run dev          # Build + start storybooks and site with portless
                     # → http://examples-react.localhost:1355 (React)
                     # → http://examples-html.localhost:1355 (HTML)
                     # → http://site.localhost:1355 (Docs site)
npm run docs         # Start just the React docs storybook
npm run docs:html    # Start just the HTML docs storybook
```

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for development setup and pull request guidelines.

## License

[MIT](./LICENSE)
