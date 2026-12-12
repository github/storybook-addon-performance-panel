/**
 * @fileoverview React Preview Addon Entry
 *
 * Includes the universal browser-level performance monitor decorator plus
 * the React.Profiler decorator for React render profiling.
 * Requires `react` and `@storybook/react` as peer dependencies.
 *
 * @example
 * // In .storybook/preview.ts (for React projects)
 * import addonPerformancePanel from '@github-ui/storybook-addon-performance-panel/react'
 *
 * const preview = definePreview({
 *   addons: [addonPerformancePanel()],
 * })
 *
 * @module react
 */
import {definePreviewAddon} from 'storybook/internal/csf'

import type {PerformancePanelTypes} from './core/performance-types'
import addonAnnotations from './preview-react'

const start = () => definePreviewAddon<PerformancePanelTypes>(addonAnnotations)
export default start

export {withReactProfiler} from './decorators/react'
export * from './index'
