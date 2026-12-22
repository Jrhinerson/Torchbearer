import { defineConfig, devices } from '@playwright/test'
import config, {
  backendPort,
  browserServers,
  demoFile,
  frontendPort,
  servers,
} from './playwright.config.ts'

// These two files took roughly half the single-worker time. New files automatically
// join the first project. Each project keeps one worker and an independent app.
const longFiles = ['**/routing.spec.ts', '**/workspace-browser.spec.ts']
const secondaryBackend =
  process.env.TORCHBEARER_TEST_SECONDARY_BACKEND_PORT ?? '18001'
const secondaryFrontend =
  process.env.TORCHBEARER_TEST_SECONDARY_FRONTEND_PORT ?? '15174'

// Check both pairs together before Playwright starts any of the four servers.
const owners = new Map<string, string>()
for (const [name, port] of Object.entries({
  TORCHBEARER_TEST_BACKEND_PORT: backendPort,
  TORCHBEARER_TEST_FRONTEND_PORT: frontendPort,
  TORCHBEARER_TEST_SECONDARY_BACKEND_PORT: secondaryBackend,
  TORCHBEARER_TEST_SECONDARY_FRONTEND_PORT: secondaryFrontend,
})) {
  if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) {
    throw new Error(
      `${name} must be a decimal port from 1 to 65535 without leading zeros`,
    )
  }
  const owner = owners.get(port)
  if (owner) throw new Error(`${name} and ${owner} both use port ${port}`)
  owners.set(port, name)
}
const second = browserServers(secondaryBackend, secondaryFrontend, true)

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
