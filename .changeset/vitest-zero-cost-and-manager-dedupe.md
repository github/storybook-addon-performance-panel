---
'@github-ui/storybook-addon-performance-panel': patch
---

- Add a runner-agnostic zero-cost no-op decorator path outside live Storybook Preview (Vitest, Jest, Playwright CT, and other portable-story runners) when neither `parameters.performancePanel.report` nor `enableHeadlessCollection()` is enabled before render, skip preview channel listeners outside Storybook Preview, move preview report listener setup into `beforeAll`, and gate `PROFILER_UPDATE` emissions on active panel visibility (with replay when the panel opens).
- Type `definePreviewAddon<PerformancePanelTypes>` (and export `PerformancePanelTypes`) so CSF Next `definePreview` stories receive typed `parameters.performancePanel` automatically.
- Deduplicate `preset.managerEntries` against Storybook 11's auto-discovered `./manager` entry so the manager bundle is registered once across root and subpath addon configurations.
