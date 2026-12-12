---
'@github-ui/storybook-addon-performance-panel': patch
---

- Add a zero-cost no-op decorator path in headless Vitest runs when neither `parameters.performancePanel.report` nor `enableHeadlessCollection()` is enabled before render, and gate `PROFILER_UPDATE` channel emissions on active panel visibility (with replay when the panel opens).
- Deduplicate `preset.managerEntries` against Storybook 11's auto-discovered `./manager` entry so the manager bundle is registered once across root and subpath addon configurations.
