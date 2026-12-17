import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

const CORE_NODE_MODULES = resolve(__dirname, '../core/node_modules')
const CORE_VERIFICATION = resolve(__dirname, '../core/verification')

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: [
      { find: /^@blindcurve\/bidV3$/, replacement: resolve(CORE_VERIFICATION, 'bidV3.ts') },
      { find: /^@blindcurve\/totalV3$/, replacement: resolve(CORE_VERIFICATION, 'totalV3.ts') },
      { find: /^viem$/, replacement: resolve(CORE_NODE_MODULES, 'viem') },
      { find: /^@ethereumjs\/evm$/, replacement: resolve(CORE_NODE_MODULES, '@ethereumjs/evm') },
      { find: /^@ethereumjs\/common$/, replacement: resolve(CORE_NODE_MODULES, '@ethereumjs/common') },
      { find: /^@ethereumjs\/util$/, replacement: resolve(CORE_NODE_MODULES, '@ethereumjs/util') },
    ],
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
  },
})
