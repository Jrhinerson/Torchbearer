import { defineConfig, devices } from '@playwright/test'
import config, { browserServers, demoFile, servers } from './playwright.config'

// These two files took roughly half the single-worker time. New files automatically
// join the first project. Each project keeps one worker and an independent app.
const longFiles = ['**/routing.spec.ts', '**/workspace-browser.spec.ts']
const second = browserServers('18001', '15174', true)

export default defineConfig({
  ...config,
  workers: 2,
  projects: [
    {
      name: 'chromium',
      workers: 1,
      testIgnore: [demoFile, ...longFiles],
      use: devices['Desktop Chrome'],
    },
    {
      name: 'chromium-routing',
      workers: 1,
      testMatch: longFiles,
      use: { ...devices['Desktop Chrome'], baseURL: second[1].url },
    },
  ],
  webServer: [...servers, ...second],
})
