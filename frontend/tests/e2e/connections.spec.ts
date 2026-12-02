import { expect, test, type Page } from '@playwright/test'
import type { GitHubConnection } from '../../src/features/settings/api'

const accounts = [
  { login: 'octo', active: true },
  { login: 'selected', active: false },
]
const empty: GitHubConnection = {
  available: true,
  unavailable_reason: '',
  account: null,
}
const saved = {
  id: 42,
  login: 'selected',
  name: 'Selected User',
  connected_at: '2026-11-27T12:00:00Z',
  reauthorization_required: false,
}

async function mockConnections(
  page: Page,
  initial = empty,
  {
    scanError = '',
    loggedOut = false,
    relinkFailure = false,
  }: { scanError?: string; loggedOut?: boolean; relinkFailure?: boolean } = {},
) {
  let connection = initial
  await page.route('**/api/v1/connections/github/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (request.method() !== 'GET')
      expect(request.headers()['x-csrftoken']).toBeTruthy()

    if (path.endsWith('/auto-connect/')) {
      if (scanError || loggedOut) {
        await route.fulfill({
          status: 503,
          json: {
            detail: scanError || 'Run gh auth login --hostname github.com.',
          },
        })
        return
      }
      if (!connection.account || connection.account.reauthorization_required) {
        connection = { ...empty, account: { ...saved, id: 1, login: 'octo' } }
      }
      await route.fulfill({ json: connection })
      return
    }
    if (path.endsWith('/scan/')) {
      if (scanError) {
        await route.fulfill({ status: 503, json: { detail: scanError } })
        return
      }
      await route.fulfill({
        json: {
          accounts: loggedOut ? [] : accounts,
          guidance: loggedOut ? 'Run gh auth login --hostname github.com.' : '',
        },
      })
      return
    }
    if (path.endsWith('/connect/')) {
      if (relinkFailure) {
        await route.fulfill({
          status: 409,
          json: { detail: 'Rescan and try again.' },
        })
        return
      }
      expect(request.postDataJSON()).toEqual({ login: 'selected' })
      connection = { ...empty, account: saved }
    } else if (request.method() === 'DELETE') {
      connection = empty
    }
    await route.fulfill({ json: connection })
  })
  await page.goto('/settings')
}

test('automatically links the active CLI account and retains an account change on reload', async ({
  page,
}) => {
  await mockConnections(page)
  const card = page.getByRole('article', { name: 'GitHub' })
  await expect(card.getByRole('link', { name: '@octo' })).toBeVisible()
  await card.getByRole('button', { name: 'Change account' }).click()
  const chooser = card.getByRole('combobox', { name: 'GitHub CLI account' })
  await expect(chooser).toHaveValue('octo')
  await chooser.selectOption('selected')
  await expect(card.getByRole('link', { name: '@octo' })).toBeVisible()
  await card.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(card.getByRole('link', { name: '@selected' })).toBeVisible()
  const verify = page.waitForResponse(
    (response) =>
      response.url().endsWith('/github/auto-connect/') && response.ok(),
  )
  await page.reload()
  await verify
  await expect(card.getByText('Connected', { exact: true })).toBeVisible()
  await card.getByRole('button', { name: 'Disconnect' }).click()
  await expect(card.getByText('Not connected')).toBeVisible()
})

test('automatically replaces a saved GitHub App connection with the CLI account', async ({
  page,
}) => {
  await mockConnections(page, {
    ...empty,
    account: { ...saved, reauthorization_required: true },
  })
  const card = page.getByRole('article', { name: 'GitHub' })
  await expect(card.getByRole('link', { name: '@octo' })).toBeVisible()
  await expect(card.getByText('Connected', { exact: true })).toBeVisible()
})

test('keeps the previous account when changing accounts fails', async ({
  page,
}) => {
  await mockConnections(
    page,
    { ...empty, account: { ...saved, login: 'octo' } },
    { relinkFailure: true },
  )
  const card = page.getByRole('article', { name: 'GitHub' })
  await card.getByRole('button', { name: 'Change account' }).click()
  await card.getByRole('combobox').selectOption('selected')
  await card.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(card.getByRole('alert')).toContainText('Rescan and try again.')
  await expect(card.getByRole('link', { name: '@octo' })).toBeVisible()
})

for (const scanError of [
  'Install GitHub CLI 2.81.0 or later.',
  'Update GitHub CLI to version 2.81.0 or later.',
  'Could not check GitHub CLI. Try again in a moment.',
]) {
  test(`explains scan errors: ${scanError}`, async ({ page }) => {
    await mockConnections(page, empty, { scanError })
    await page.getByRole('button', { name: 'Rescan' }).click()
    await expect(page.getByRole('alert')).toContainText(scanError)
  })
}

test('explains signing in and fits the CLI account picker at 320px', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 800 })
  await mockConnections(page, empty, { loggedOut: true })
  const card = page.getByRole('article', { name: 'GitHub' })
  await card.getByRole('button', { name: 'Rescan' }).click()
  await expect(card.getByText(/gh auth login/)).toBeVisible()
  expect(
    await card.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true)
})
