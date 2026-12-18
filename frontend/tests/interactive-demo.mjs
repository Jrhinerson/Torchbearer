// Run against a fresh scripts/demo.py instance. This exercises the compiled app.
import { chromium, expect } from '@playwright/test'
import assert from 'node:assert/strict'

const port = Number(process.argv[2] ?? 5178)
assert(Number.isInteger(port) && port > 0 && port < 65536)
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const errors = []
  let expectReconnect = false
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('response', (response) => {
    if (
      expectReconnect &&
      response.status() === 409 &&
      response.url().endsWith('/github/browse/')
    ) {
      expectReconnect = false
      return
    }
    if (response.status() >= 400) errors.push(response.url())
  })
  const by = (role, name) => page.getByRole(role, { name, exact: true })
  const click = (name) => by('button', name).click()
  const origin = 'http://127.0.0.1:' + port
  await page.goto(origin)
  assert.equal(new URL(page.url()).origin, origin)
  await expect(page.locator('html')).toHaveAttribute('data-demo', 'interactive')
  await expect(page.getByRole('article')).toHaveCount(15)

  await expect(page.getByRole('article').last()).toBeInViewport()
  await expect(page.getByText('Filter', { exact: true })).toHaveCount(0)
  await expect(by('list', 'Workflow progress')).toHaveCount(15)
  await click('Review 4 waiting')
  await expect(by('tab', 'Checks')).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByText(/Same failure as attempt 2/)).toBeVisible()
  await click('Next waiting task')
  await by('tab', 'Question').click()
  await expect(by('textbox', 'Answer and instructions')).toBeVisible()
  await page.locator('.snooze-options summary').click()
  await click('30 minutes')
  await expect(by('button', 'Review 3 waiting')).toBeVisible()
  await by('link', 'Open Harden Redis reconnects').click()
  await expect(by('tab', 'Activity')).toHaveAttribute('aria-selected', 'true')
  await expect(
    by('tabpanel', 'Activity').getByText('Running integration tests', {
      exact: true,
    }),
  ).toBeVisible()
  await expect(by('button', 'Stop run')).toBeEnabled()
  await click('Back to Board')
  await page.keyboard.press('Control+k')
  await by('combobox', 'Find tasks, projects and actions').fill('webhook')
  await page.keyboard.press('Enter')
  await by('tab', 'Changes').click()
  await expect(page.getByText('webhooks.py', { exact: true })).toBeVisible({
    timeout: 15000,
  })
  await expect(page.getByText('1 new test', { exact: true })).toBeVisible()
  await by('combobox', 'Diff view').selectOption('split')
  await expect(page.locator('.diff-pair').first()).toBeVisible()
  await page.locator('.diff-comment').first().press('Enter')
  await expect(by('dialog', 'Request changes')).toBeVisible()
  await click('Cancel')
  await by('tab', 'Checks').click()
  await expect(by('tabpanel', 'Checks').getByText(/28 passed/)).toBeVisible()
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
  await click('Import issues')
  await click('demo/torchbearer')
  await expect(by('checkbox', 'Select demo/torchbearer#135')).toBeDisabled()
  for (const number of [144, 143])
    await by('checkbox', 'Select demo/torchbearer#' + number).check()
  await click('Review 2 issues')
  await expect(by('combobox', 'Local project')).toHaveCount(2)
  await click('Add 2 to backlog')
  await expect(page.getByRole('article')).toHaveCount(17)

  await click('New Task')
  await by('textbox', 'Title *').fill('Review invoice labels')
  await click('Project optional Select a project')
  await click('Select Ledger')
  await click('Create & start planning')
  await click('Approve plan & start Integrate')
  await expect(by('button', 'Approve & start review')).toBeEnabled({
    timeout: 15000,
  })
  await by('link', 'Workflows').click()
  await expect(page.getByText('19 of 19 work types')).toBeVisible()
  await by('link', 'Settings').click()
  await expect(page.getByText('@demo-user')).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await by('link', 'Operations').click()
  await expect(
    page.getByRole('button', { name: /^Needs you/ }),
  ).toHaveAttribute('aria-pressed', 'true')
  await expect(
    page.getByRole('region', { name: 'Active', exact: true }),
  ).toBeHidden()
  await expect(by('button', 'Review 4 waiting')).toBeInViewport()
  await assert.doesNotReject(async () => {
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth),
      390,
    )
  })

  await click('GitHub')
  await click('Import issues')
  await click('demo/ledger')
  await by('checkbox', 'Select demo/ledger#144').check()
  await page
    .getByRole('button', { name: /#144 Add workflow export to JSON/ })
    .click()
  await expect(by('heading', 'Add workflow export to JSON')).toBeVisible()
  await expect(by('button', '← Issues')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(by('combobox', 'Issue state')).toBeVisible()
  const csrf = await page.request.get(origin + '/api/v1/csrf/')
  const { csrfToken } = await csrf.json()
  const expired = await page.request.post(
    origin + '/api/v1/connections/github/demo-expire/',
    {
      headers: { 'X-CSRFToken': csrfToken },
    },
  )
  assert(expired.ok())
  expectReconnect = true
  await by('combobox', 'Issue state').selectOption('closed')
  await click('Reconnect GitHub')
  await by('combobox', 'Issue state').selectOption('open')
  await expect(by('checkbox', 'Select demo/ledger#144')).toBeChecked()
  await click('Clear')
  await click('GitHub Projects')
  await click('Release roadmap')
  await expect(by('checkbox', 'Select demo/ledger#143')).toBeVisible()
  await page.keyboard.press('Escape')
  await by('link', 'Settings').click()
  await click('GitHub connection')
  await click('Test connection')
  await expect(page.getByText('Verified in the fictional demo.')).toHaveCount(5)

  await page.setViewportSize({ width: 1440, height: 900 })
  await by('link', 'Operations').click()
  await click('GitHub')
  await click('Refresh linked issues')
  const updates = by('dialog', 'GitHub updates')
  await expect(
    updates.getByText('Pull request merged', { exact: true }),
  ).toBeVisible()
  await expect(updates.getByText('Issue closed', { exact: true })).toBeVisible()
  await expect(
    updates.getByText('GitHub check failed', { exact: true }),
  ).toBeVisible()
  await click('Done')

  await by('link', 'Open Fix mobile dialog overflow').click()
  await expect(by('tab', 'Checks')).toHaveAttribute('aria-selected', 'true')
  await expect(
    by('tabpanel', 'Checks').getByText('Expected one delivery, received two.', {
      exact: false,
    }),
  ).toBeVisible()
  await click('Create follow-up task')
  await expect(
    by('heading', 'Investigate Integration tests · Windows · PR #152'),
  ).toBeVisible()
  await click('Back to Board')

  await by('link', 'Open Accept cache invalidation strategy').click()
  await click('Prepare pull request')
  await click('Review publishing')
  await expect(by('dialog', 'Confirm publication')).toBeVisible()
  await click('Commit, push & open draft PR')
  await expect(
    page.getByRole('link', { name: /^Open pull request #/ }),
  ).toBeVisible({ timeout: 20000 })
  await click('Close draft')
  await click('Back to Board')
  await click('GitHub')
  await page.getByRole('button', { name: /^Review updates/ }).click()
  await updates
    .locator('.github-update-row')
    .filter({ hasText: 'Restore CSV date formatting' })
    .getByRole('button', { name: 'Review update' })
    .click()
  await expect(updates.getByText('Merged', { exact: true })).toBeVisible()
  await click('Confirm merged work')
  await expect(
    updates.getByText('Restore CSV date formatting', { exact: true }),
  ).toHaveCount(0)
  await click('Done')
  assert.deepEqual(errors, [])
  console.log('Interactive demo passed')
} finally {
  await browser.close()
}
