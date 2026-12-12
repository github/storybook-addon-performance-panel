---
'@github-ui/storybook-addon-performance-panel': major
---

v2 makes the universal (framework-agnostic) entry the default, moves React Profiler integration to `./react`, raises minimum runtime versions to Storybook 11 and Node 24, removes deprecated APIs and metric fields, and adds headless CI, Vitest, and MCP collection APIs.

### Breaking changes

- **Default entry is now universal (no React dependency):** `@github-ui/storybook-addon-performance-panel`, `./preset`, and `./preview` now collect browser metrics only. React Profiler support moved to `@github-ui/storybook-addon-performance-panel/react` (which also exports `withReactProfiler`), `./react/preset`, and `./react/preview`. `./universal`, `./universal/preset`, and `./universal/preview` remain in v2 as deprecated aliases to the default entry (with no runtime warning).
- **Minimum Storybook and Node versions:** Requires `storybook` `^11.0.0` (and `@storybook/react` `^11.0.0` and `react` `^18 || ^19` when using `./react`) and Node `>=24`.
- **Renamed addon and panel IDs:** `ADDON_ID` changed to `'storybook-addon-performance-panel'` and `PANEL_ID` changed to `'storybook-addon-performance-panel/panel'`. Both constants are now exported from `.` and `./react`.
- **Removed `./components` and `performanceStore`:** Deleted `PerformanceProvider`, `ProfiledComponent`, `ReactProfilerWrapper`, and `performanceStore`. Use the addon decorators (`withPerformanceMonitor` / `withReactProfiler`).
- **Removed 11 deprecated/placeholder `PerformanceMetrics` fields:** Removed `forcedReflowCount`, `eventListenerCount`, `observerCount`, `droppedFrames`, `paintTime`, `maxPaintTime`, `paintCount`, `paintJitter`, `domMutationsPerFrame`, `scriptEvalTime`, and `compositorLayers`. Use the replacement fields (`loafsWithForcedStyleAndLayout`, `inferredDroppedFrames`, `pointerFrameInterval`, `maxPointerFrameInterval`, `initialPaintMilestones`, `domMutationsPerSecond`, `scriptResourceLoadTime`, `layerPromotionCandidates`). Added `avgInputDelay`, `avgProcessingTime`, and `avgPresentationDelay`.
- **Narrowed metric contract types:** `MetricProvenance` no longer includes `'unsupported'` (now `'native' | 'derived' | 'heuristic'`) and `MetricQuality` no longer includes `'unavailable'` (now `'high' | 'medium' | 'low'`). Every metric in `PERFORMANCE_METRIC_METADATA` keeps a provenance and quality; unsupported APIs are signaled by the `*Supported` flags (such as `eventTimingSupported` and `loafSupported`) or `null` values. Remove comparisons and branches on the dropped values.

### New features (Experimental)

> **Experimental:** The `./test` helpers, report schema, `parameters.performancePanel` reporting options, browser bridge (`window.__STORYBOOK_PERFORMANCE__`), and `/__performance-panel/report` dev-server endpoint are experimental and may change in v2.x minor releases as Storybook's MCP and Open Services APIs mature.

- **Headless test helpers (`@github-ui/storybook-addon-performance-panel/test`):** Added `enableHeadlessCollection`, `disableHeadlessCollection`, `getStoryMetrics`, `getStoryPerformanceReport`, `evaluatePerformanceReport`, `summarizePerformanceReport`, and `formatPerformanceFindings`.
- **Per-story and programmatic budget overrides:** Configure `parameters.performancePanel.budgets` (or pass `{ budgets }` to `evaluatePerformanceReport` / `getStoryPerformanceReport` / `getReport` / `getSummaryReport`) with a numeric hard error threshold or `{ warning, error }` bounds.
- **Storybook 11 `afterEach` reporting hook:** When headless collection or `parameters: { performancePanel: { report: true } }` is enabled, waits 2 animation frames (plus optional `parameters.performancePanel.settleMs`) and attaches a structured v2 `PerformanceReport` via `context.reporting.addReport({ type: 'performance', version: 2, result, status })` (captured in `@storybook/addon-vitest` `task.meta.reports`). Set `parameters.performancePanel.failOnError: true` to throw on error-threshold findings for CI and `@storybook/addon-mcp` `test-run`.
- **Browser bridge for MCP tools:** Exposes `window.__STORYBOOK_PERFORMANCE__` (`getReport(options?)`, `getSummaryReport(options?)`, `getMetrics()`, `enableHeadlessCollection()`, `disableHeadlessCollection()`) for Playwright MCP and Chrome DevTools MCP.
- **Dev-server HTTP report endpoint:** Added `GET /__performance-panel/report` (with optional `?collectMs=<ms>&timeout=<ms>&reset=1&storyId=<id>&detail=summary|full`) over Storybook's server channel for live MCP and agent tooling, with `403` protection against `Sec-Fetch-Site: cross-site` and `same-site` browser requests (allowing same-origin and headerless CLI/MCP clients), `403` (`reason: 'reset-header-required'`) for `?reset=1` requests that omit the non-CORS-safelisted `X-Performance-Panel-Reset: 1` header (so browser pages cannot reset metrics cross-origin), `409` conflict responses on `story-changed` or `collection-reset`, and `429` bounding on concurrent in-flight requests.

### Migration guide

1. Upgrade to Storybook 11 (`^11.0.0`) and Node 24+.
2. **React projects:** Update `.storybook/main.ts` and `.storybook/preview.ts` to import from `@github-ui/storybook-addon-performance-panel/react`.
3. **Non-React projects:** Switch from `@github-ui/storybook-addon-performance-panel/universal` to `@github-ui/storybook-addon-performance-panel` (the `./universal` alias remains in v2 as a deprecated alias with no runtime warning).
4. **Manager config:** If you reference `selectedPanel: 'primer-performance-monitor/panel'`, update it to `'storybook-addon-performance-panel/panel'` (or import `PANEL_ID`).
5. **Custom metric consumers:** Replace removed `PerformanceMetrics` fields with their v2 counterparts and remove any imports from `./components`.
6. **Metric contract types:** Remove any checks or branches on `MetricProvenance` `'unsupported'` or `MetricQuality` `'unavailable'`. Use the `*Supported` flags or `null` values to detect unsupported metrics.
