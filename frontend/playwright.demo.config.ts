import { defineConfig } from '@playwright/test'
import config, { demoFile, servers } from './playwright.config'

export default defineConfig({
  ...config,
  testMatch: demoFile,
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
