## Contributing

[fork]: https://github.com/github/storybook-addon-performance-panel/fork
[pr]: https://github.com/github/storybook-addon-performance-panel/compare

Hi there! We're thrilled that you'd like to contribute to this project. Your help is essential for keeping it great.

Contributions to this project are [released](https://help.github.com/articles/github-terms-of-service/#6-contributions-under-repository-license) to the public under the [project's open source license](LICENSE).

Please note that this project is released with a [Contributor Code of Conduct](CODE_OF_CONDUCT.md). By participating in this project you agree to abide by its terms.

## Project structure

This is an npm workspaces monorepo with multiple packages:

| Directory | Package | Description |
|-----------|---------|-------------|
| `packages/storybook-addon-performance-panel` | `@github-ui/storybook-addon-performance-panel` | The addon — collectors, panel UI, and types |
| `packages/examples-react` | `@github-ui/examples-react` | React docs storybook (`@storybook/react-vite`) |
| `packages/examples-html` | `@github-ui/examples-html` | HTML docs storybook (`@storybook/html-vite`) |
| `packages/storybook-config` | `@github-ui/storybook-config` | Shared storybook config (theming, features, Vite helpers) |
| `packages/website` | `@github-ui/website` | Documentation site built with TanStack Start + MDX, generating `llms.txt` |

### Useful commands

| Command | Description |
|---------|-------------|
| `npm run build` | Build the addon |
| `npm run build:watch` | Build the addon in watch mode |
| `npm run benchmark` | Measure addon overhead in headless Chromium |
| `npm test` | Run tests |
| `npm run test:e2e` | Run live Storybook 11 Playwright E2E smoke test |
| `npm run lint` | Lint with ESLint + Prettier |
| `npm run tsc` | Type-check the addon |
| `npm run tsc:website` | Type-check the documentation site |
| `npm run dev` | Build + start both storybooks and the docs site with [portless](https://github.com/nicolo-ribaudo/portless) |
| `npm run docs` | Build the addon and start the React docs storybook |
| `npm run docs:build` | Build the addon and the React docs for production |
| `npm run docs:html` | Build the addon and start the HTML docs storybook |
| `npm run docs:html:build` | Build the HTML docs for production |
| `npm run site` | Build the addon and start the documentation site |
| `npm run site:build` | Build the documentation site for production |

### Overhead benchmarks

Run `npm run benchmark` to measure the same lifecycle, raw DOM, and React workloads with the addon disabled, with the panel hidden, and with the panel visible. The command writes machine-readable results to `packages/storybook-addon-performance-panel/benchmark-results.json`. CI uploads each result as the `addon-overhead-benchmark` artifact. Benchmark results are diagnostic data, not pass/fail performance budgets. Compare results from the same machine and browser environment to reduce variance.

#### Portless dev URLs

When using `npm run dev`, each storybook and the docs site are served at stable `.localhost` URLs via [portless](https://github.com/nicolo-ribaudo/portless):

- **React docs:** `http://examples-react.localhost:1355`
- **HTML docs:** `http://examples-html.localhost:1355`
- **Docs site:** `http://site.localhost:1355`

## Prerequisites for running and testing code

These are one time installations required to be able to test your changes locally as part of the pull request (PR) submission process.

1. Install [Node.js](https://nodejs.org/) v26 (the supported runtime minimum is v24)
1. Install dependencies: `npm install`
1. Install Playwright browsers: `npx playwright install chromium firefox webkit` (required for `npm test` browser projects, `npm run test:e2e`, and `npm run benchmark`). To run browser tests with Chromium only, install Chromium (`npx playwright install chromium`) and run `VITEST_BROWSER=chromium npx vitest run --project browser` from `packages/storybook-addon-performance-panel` (or `npx vitest run --project unit` for Node-only tests).

## Submitting a pull request

1. [Fork][fork] and clone the repository
1. Install the dependencies: `npm install`
1. Build the addon: `npm run build`
1. Make sure the tests pass on your machine: `npm test`
1. Make sure the linter passes: `npm run lint`
1. Create a new branch: `git checkout -b my-branch-name`
1. Make your change, add tests, and make sure the tests and linter still pass
1. Push to your fork and [submit a pull request][pr]
1. Pat yourself on the back and wait for your pull request to be reviewed and merged.

Here are a few things you can do that will increase the likelihood of your pull request being accepted:

- Write tests.
- Keep your change as focused as possible. If there are multiple changes you would like to make that are not dependent upon each other, consider submitting them as separate pull requests.
- Write a [good commit message](http://tbaggery.com/2008/04/19/a-note-about-git-commit-messages.html).

## Resources

- [How to Contribute to Open Source](https://opensource.guide/how-to-contribute/)
- [Using Pull Requests](https://help.github.com/articles/about-pull-requests/)
- [GitHub Help](https://help.github.com)