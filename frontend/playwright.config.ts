import { defineConfig, devices } from '@playwright/test'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const backendPort = process.env.TORCHBEARER_TEST_BACKEND_PORT ?? '18000'
export const frontendPort =
  process.env.TORCHBEARER_TEST_FRONTEND_PORT ?? '15173'
const python = path.join(
  root,
  '.venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
)

export const demoFile = '**/populated-demo.spec.ts'
export const servers = browserServers(backendPort, frontendPort)

export default defineConfig({
  testDir: './tests/e2e',
  testIgnore: demoFile,
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: 'list',
  reportSlowTests: { max: 10, threshold: 10_000 },
  outputDir: '../test-results',
  use: {
    baseURL: `http://127.0.0.1:${frontendPort}`,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: servers,
})

export function browserServers(
  backend: string,
  frontend: string,
  secondary = false,
) {
  const testEnvironment = {
    TORCHBEARER_BACKEND_PORT: backend,
    TORCHBEARER_FRONTEND_PORT: frontend,
  }
  return [
    {
      command: `"${python}" "${path.join(root, 'scripts/test_server.py')}"`,
      url: `http://127.0.0.1:${backend}/api/v1/health/`,
      env: testEnvironment,
      reuseExistingServer: false,
      gracefulShutdown: { signal: 'SIGTERM' as const, timeout: 15000 },
      timeout: 30000,
    },
    {
      command: 'npm run dev',
      url: `http://127.0.0.1:${frontend}`,
      env: {
        ...testEnvironment,
        TORCHBEARER_TEST_SECONDARY: secondary ? '1' : '0',
      },
      reuseExistingServer: false,
      timeout: 30000,
    },
  ]
}
