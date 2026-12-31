import { resolve } from 'node:path'

import swc from 'unplugin-swc'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: [
      'test/editor/content-contract.spec.ts',
      'test/editor/live-photo-formats.spec.ts',
      'test/editor/suzuri-spike.spec.ts',
      'test/editor/plate-content.spec.ts',
      'test/editor/plate-guest-sanitization.spec.ts',
      'test/editor/plate-list-perf.spec.ts',
      'test/editor/manual-translation-source.spec.ts',
      'test/src/utils/content.util.spec.ts',
      'test/src/modules/ai/plate-translation.strategy.spec.ts',
      'test/src/modules/draft/draft.service.spec.ts',
      'test/src/modules/post/post.service.spec.ts',
      'test/src/modules/file/file.controller.spec.ts',
      'test/src/modules/file/file-reference.service.spec.ts',
      'test/src/modules/batch1-visibility.spec.ts',
      'test/src/modules/batch1-draft-contracts.spec.ts',
      'test/src/modules/batch2-routing-and-pages.spec.ts',
      'test/src/modules/batch3-search-and-aggregate.spec.ts',
      'test/src/modules/batch4-counting-cache-and-queries.spec.ts',
      'test/src/modules/batch5-murmur-pagination.spec.ts',
      'test/src/modules/ai/translation-consistency.service.spec.ts',
      'test/src/modules/ai/ai-translation.service.spec.ts',
      'test/src/processors/helper/helper.translation.service.spec.ts',
      'test/modules/helper/link-meta.spec.ts',
    ],
    globals: true,
    environment: 'node',
    env: { NODE_ENV: 'development', TEST: '1' },
    setupFiles: ['./test/setup-global.ts'],
  },
  resolve: { alias: { '~': resolve(import.meta.dirname, 'src') } },
  esbuild: false,
  plugins: [swc.vite()],
})
