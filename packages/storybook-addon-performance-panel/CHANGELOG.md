# @github-ui/storybook-addon-performance-panel

## 2.1.0

### Minor Changes

- [#246](https://github.com/github/storybook-addon-performance-panel/pull/246) [`abd76f7`](https://github.com/github/storybook-addon-performance-panel/commit/abd76f76eff9f721561a0c4e9aae2d6e34a493dd) Thanks [@mattcosta7](https://github.com/mattcosta7)! - - Add a runner-agnostic zero-cost no-op decorator path outside live Storybook Preview (Vitest, Jest, Playwright CT, and other portable-story runners) when neither `parameters.performancePanel.report` nor `enableHeadlessCollection()` is enabled before render, skip preview channel listeners outside Storybook Preview, move preview report listener setup into `beforeAll`, and gate `PROFILER_UPDATE` emissions on active panel visibility (with replay when the panel opens).
  - Invoke `Story()` directly in `withReactProfiler` (matching Storybook 11's `applyDecorators` contract so inner decorators run synchronously without an extra React fiber boundary) and skip `<ReactProfilerBridge>` on non-story view modes such as docs.
  - Type `definePreviewAddon<PerformancePanelTypes>` (and export `PerformancePanelTypes`) so CSF Next `definePreview` stories receive typed `parameters.performancePanel` automatically.
  - Deduplicate `preset.managerEntries` against Storybook 11's auto-discovered `./manager` entry so the manager bundle is registered once across root and subpath addon configurations.

## 2.0.0

### Major Changes

- [#243](https://github.com/github/storybook-addon-performance-panel/pull/243) [`10f9366`](https://github.com/github/storybook-addon-performance-panel/commit/10f9366f7f0e408a4d84cac4870fb4f4cd36fcfd) Thanks [@mattcosta7](https://github.com/mattcosta7)! - v2 makes the universal (framework-agnostic) entry the default, moves React Profiler integration to `./react`, raises minimum runtime versions to Storybook 11 and Node 24, removes deprecated APIs and metric fields, and adds headless CI, Vitest, and MCP collection APIs.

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

## 1.3.2

### Patch Changes

- [#227](https://github.com/github/storybook-addon-performance-panel/pull/227) [`e73d65a`](https://github.com/github/storybook-addon-performance-panel/commit/e73d65ae6585fc8dd4cacfc7931a8cd2398eda50) Thanks [@mattcosta7](https://github.com/mattcosta7)! - Support Storybook 11 beta by replacing the removed `WithTooltip` with `PopoverProvider` for metric info popovers. The peer range now states the real Storybook 10 floor (10.1.0).

## 1.3.1

### Patch Changes

- [#198](https://github.com/github/storybook-addon-performance-panel/pull/198) [`4767b3d`](https://github.com/github/storybook-addon-performance-panel/commit/4767b3d9b3e1a0d13a9132c4764db38c450358f9) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update transitive brace-expansion dependencies used by the development and build tools.

- [#201](https://github.com/github/storybook-addon-performance-panel/pull/201) [`10e6b26`](https://github.com/github/storybook-addon-performance-panel/commit/10e6b26bb089196d7909d3facd7c67328708f5b4) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update the Storybook development environment to 11.0.0-alpha.6 while retaining compatibility with Storybook 10 and 11.

## 1.3.0

### Minor Changes

- [#164](https://github.com/github/storybook-addon-performance-panel/pull/164) [`726cf2e`](https://github.com/github/storybook-addon-performance-panel/commit/726cf2eacd81dcfe303776e0d4b52015d15d46b6) Thanks [@mattcosta7](https://github.com/mattcosta7)! - Add bounded native attribution for layout-shift sources, forced style and layout work, Element Timing raw timestamps and URLs, and script Resource Timing URLs and initiators.

- [#188](https://github.com/github/storybook-addon-performance-panel/pull/188) [`9951095`](https://github.com/github/storybook-addon-performance-panel/commit/9951095b0871520e51979260529cc33cd3662a70) Thanks [@mattcosta7](https://github.com/mattcosta7)! - Add Storybook 11 support while retaining compatibility with Storybook 10.

- [#162](https://github.com/github/storybook-addon-performance-panel/pull/162) [`c8eccc3`](https://github.com/github/storybook-addon-performance-panel/commit/c8eccc334b118711a62b44999c7b37382d874acc) Thanks [@mattcosta7](https://github.com/mattcosta7)! - Add accurately named metric aliases, normalized units, and exhaustive provenance and quality metadata while deprecating misleading legacy fields. Update the panel to report pointer frame intervals, document paint milestones, script resource loading time, layer-promotion candidates, and DOM mutations per second.

- [#163](https://github.com/github/storybook-addon-performance-panel/pull/163) [`27b8fdd`](https://github.com/github/storybook-addon-performance-panel/commit/27b8fddab5077dfe94b02721789753c22f690964) Thanks [@mattcosta7](https://github.com/mattcosta7)! - Calibrate frame budgets to the display refresh rate, report observed intervals separately from inferred dropped frames, and exclude inactive iframe gaps from frame metrics.

- [#165](https://github.com/github/storybook-addon-performance-panel/pull/165) [`9ee621c`](https://github.com/github/storybook-addon-performance-panel/commit/9ee621caaf0a93ab588d14e6a22dc6b4b4bf0625) Thanks [@mattcosta7](https://github.com/mattcosta7)! - Reduce open-panel overhead by scoping DOM work to the story root, coalescing pointer RAFs, chunking layer scans, replacing global forced-reflow patches with separately named native LoAF evidence, and adding benchmark-only overhead telemetry. The deprecated `forcedReflowCount` field is now unsupported and remains `0` rather than changing meaning.

## 1.2.0

### Minor Changes

- [#156](https://github.com/github/storybook-addon-performance-panel/pull/156) [`a77f3a6`](https://github.com/github/storybook-addon-performance-panel/commit/a77f3a6cddc09d90695471ff8ec15abc9ec932e1) Thanks [@mattcosta7](https://github.com/mattcosta7)! - Scope buffered browser performance entries to the active story and report Element Timing values relative to story start.

- [#158](https://github.com/github/storybook-addon-performance-panel/pull/158) [`5b1ad35`](https://github.com/github/storybook-addon-performance-panel/commit/5b1ad352d72b95b2a38caaecee9da2f0dda94a1e) Thanks [@mattcosta7](https://github.com/mattcosta7)! - Pause browser collectors, DOM observation, metric transport, and sparkline sampling while the performance panel is hidden.

### Patch Changes

- [#157](https://github.com/github/storybook-addon-performance-panel/pull/157) [`68952f4`](https://github.com/github/storybook-addon-performance-panel/commit/68952f452534c9145503df0b6b24470e9ddf3585) Thanks [@mattcosta7](https://github.com/mattcosta7)! - Avoid synthetic first-frame samples and pause frame collection while the preview document is hidden.

## 1.1.4

### Patch Changes

- [#61](https://github.com/github/storybook-addon-performance-panel/pull/61) [`def57fd`](https://github.com/github/storybook-addon-performance-panel/commit/def57fd46bbac63f37896978fb1b54ba689f2c68) Thanks [@copilot-swe-agent](https://github.com/apps/copilot-swe-agent)! - Add root-level `preset.js` shim for Storybook integration catalog compatibility

## 1.1.3

### Patch Changes

- [#59](https://github.com/github/storybook-addon-performance-panel/pull/59) [`1140eea`](https://github.com/github/storybook-addon-performance-panel/commit/1140eead4a8eabca5bd3df8a1a0ce6e8a808a474) Thanks [@copilot-swe-agent](https://github.com/apps/copilot-swe-agent)! - Fix package.json metadata for Storybook integration catalog: switch icon from SVG to PNG, remove unrecognized "lit" framework, and add top-level `main`/`types` fields.

## 1.1.2

### Patch Changes

- [#57](https://github.com/github/storybook-addon-performance-panel/pull/57) [`378088c`](https://github.com/github/storybook-addon-performance-panel/commit/378088c3f7a49bbe29df9491af79f518d49f0e70) Thanks [@copilot-swe-agent](https://github.com/apps/copilot-swe-agent)! - Update keywords in package.json to improve discoverability.

## 1.1.1

### Patch Changes

- [#54](https://github.com/github/storybook-addon-performance-panel/pull/54) [`a80cfd7`](https://github.com/github/storybook-addon-performance-panel/commit/a80cfd73566ba9591cdcd06f8d5d2bd26538be57) Thanks [@copilot-swe-agent](https://github.com/apps/copilot-swe-agent)! - Add `storybook-addons` keyword as the first keyword in package.json so the addon is discoverable by the Storybook integration catalog.

## 1.1.0

### Minor Changes

- [#41](https://github.com/github/storybook-addon-performance-panel/pull/41) [`6d3e5eb`](https://github.com/github/storybook-addon-performance-panel/commit/6d3e5eb4e29c1ab31e2542d2038f28091852bb06) Thanks [@mattcosta7](https://github.com/mattcosta7)! - Add framework-agnostic support via new universal entry points and split decorator architecture.

  New entry points:
  - `./universal` — non-React public API (universal decorator + core)
  - `./react` — React-specific API with Profiler support

  New files:
  - `core/preview-core.ts` — shared `PerformanceMonitorCore` class
  - `decorators/universal.ts` — framework-agnostic decorator
  - `decorators/react.tsx` — React.Profiler bridge decorator
  - `preset-universal.ts` / `preview-universal.ts` — Storybook preset for non-React frameworks

  The React decorator stack is now `[withPerformanceMonitor, withReactProfiler]`, where the universal layer handles browser-level metrics and the React layer adds Profiler integration.

### Patch Changes

- [#39](https://github.com/github/storybook-addon-performance-panel/pull/39) [`1f8f843`](https://github.com/github/storybook-addon-performance-panel/commit/1f8f843f0a66cb58a828ee853dfa82da1df7a817) Thanks [@mattcosta7](https://github.com/mattcosta7)! - Reorganize internal file structure: move `performance-store` and `performance-types` into `core/`, move `performance-decorator`, `react-profiler-wrapper`, and `ReportReactRenderProfileContext` into `react/`. Remove unused `./react` and `./components` subpath exports. No public API or behavioral changes.

## 1.0.1

### Patch Changes

- [#35](https://github.com/github/storybook-addon-performance-panel/pull/35) [`8bc7842`](https://github.com/github/storybook-addon-performance-panel/commit/8bc784229794c53b820652dd5d92e77ee7847684) Thanks [@mattcosta7](https://github.com/mattcosta7)! - Improve forced reflow detection by instrumenting CSS style property setters. Previously only layout-triggering getter reads were monitored, so write-then-read patterns using `element.style.width = '...'` or `style.setProperty()` were missed. The collector now intercepts writes to layout-affecting CSS properties (width, height, margin, padding, position, etc.) to correctly mark layout as dirty before a subsequent reflow-triggering read.

- [#35](https://github.com/github/storybook-addon-performance-panel/pull/35) [`4a26caf`](https://github.com/github/storybook-addon-performance-panel/commit/4a26caf59e6c0b03857d2a420bd87ef297ec8d9e) Thanks [@mattcosta7](https://github.com/mattcosta7)! - Fix Element Timing collector not clearing on reset or story switch. Entries from the browser's performance timeline persisted across resets because `buffered: true` replayed stale entries. The collector now tracks an epoch timestamp and filters out entries recorded before the last reset/start.

## 1.0.0

### Major Changes

- [#13](https://github.com/github/storybook-addon-performance-panel/pull/13) [`ab71326`](https://github.com/github/storybook-addon-performance-panel/commit/ab7132619c6a6048a4c645d3c441dc42f70ac60b) Thanks [@mattcosta7](https://github.com/mattcosta7)! - Fix cross-browser test failures, parallelize CI with browser matrix, and add automated release workflow with changesets
