// Run against a fresh scripts/demo.py instance. This exercises the compiled app.
import { chromium, expect } from '@playwright/test'
import assert from 'node:assert/strict'

const port = Number(process.argv[2] ?? 5178)
assert(Number.isInteger(port) && port > 0 && port < 65536)
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 910 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('response', (response) => {
    if (response.status() >= 400) errors.push(response.url())
  })
  const by = (role, name) => page.getByRole(role, { name, exact: true })
  const click = (name) => by('button', name).click()
  const origin = 'http://127.0.0.1:' + port
  await page.goto(origin)
  assert.equal(new URL(page.url()).origin, origin)
  await expect(page.locator('html')).toHaveAttribute('data-demo', 'interactive')
  await expect(page.getByRole('article')).toHaveCount(15)

  const search = by('searchbox', 'Search tasks')
  await search.fill('#135')
  await expect(page.getByRole('article')).toHaveCount(1)
  await search.clear()
  await page.keyboard.press('Control+k')
  await by('combobox', 'Find tasks, projects and actions').fill('webhook')
  await page.keyboard.press('Enter')
  await by('tab', 'Changes').click()
  await expect(page.locator('.workspace-inspector')).toContainText(
    'webhooks.py',
  )
  await by('tab', 'Checks (1)').click()
  await expect(page.locator('.workspace-inspector')).toContainText('28 passed')
  await click('Browser')
  await click('Go')
  const frame = by('img', 'Browser viewport')
  await expect(frame).toBeVisible({ timeout: 15000 })
  await click('Pick element')
  await frame.click({ position: { x: 110, y: 108 } })
  const note = 'Align the invoice heading'
  await by('textbox', 'Annotation comment').fill(note)
  await click('Attach to draft')
  await expect(by('list', 'Browser annotations')).toContainText(note)
  await click('Remove browser annotation: ' + note)
  await click('Back to Board')

  await click('GitHub')
  await click('demo/torchbearer')
  await expect(by('checkbox', 'Select demo/torchbearer#135')).toBeDisabled()
  for (const number of [144, 143])
    await by('checkbox', 'Select demo/torchbearer#' + number).check()
  await by('combobox', 'Target project').selectOption({ label: 'Torchbearer' })
  await click('Add 2 to backlog')
  await expect(page.getByRole('article')).toHaveCount(17)

  await click('New Task')
  await by('textbox', 'Title *').fill('Review invoice labels')
  await click('Project optional Select a project')
  await click('Select Ledger')
  await click('Create & start planning')
  await click('Approve plan & start Integrate')
  await expect(
    by('button', 'Approve implementation & start Code Review'),
  ).toBeEnabled({ timeout: 15000 })
  await by('link', 'Workflows').click()
  await expect(page.getByText('19 of 19 work types')).toBeVisible()
  await by('link', 'Settings').click()
  await expect(page.getByText('@demo-user')).toBeVisible()
  assert.deepEqual(errors, [])
  console.log('Interactive demo passed')
} finally {
  await browser.close()
}
