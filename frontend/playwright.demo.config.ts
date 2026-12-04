import { defineConfig, type TestConfigWebServer } from '@playwright/test'
import config from './playwright.config'

const servers = config.webServer as TestConfigWebServer[]
export default defineConfig({
  ...config,
  testMatch: '**/populated-demo.spec.ts',
  testIgnore: [],
  outputDir: '../test-results-demo',
  webServer: [
    {
      ...servers[0],
      env: { ...servers[0].env, TORCHBEARER_TEST_POPULATED: '1' },
    },
    servers[1],
  ],
})
