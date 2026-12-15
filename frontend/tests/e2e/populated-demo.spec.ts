import { expect, test } from '@playwright/test'

test('renders 40 mixed tasks and discovery evidence without allowing execution', async ({
  page,
}, testInfo) => {
  await page.goto('/')
  await expect(
    page.getByRole('status').filter({ hasText: 'Read-only demo' }),
  ).toBeVisible()
  await expect(page.getByRole('article')).toHaveCount(40)
  await expect(
    page.getByRole('button', { name: 'New Task', exact: true }),
  ).toBeDisabled()
  await page
    .getByRole('link', {
      name: 'Open Fix duplicate webhook deliveries',
      exact: true,
    })
    .click()
  const workspace = page.getByRole('region', {
    name: 'Fix duplicate webhook deliveries',
    exact: true,
  })
  await expect(
    workspace.getByRole('button', {
      name: 'Approve & start review',
      exact: true,
    }),
  ).toBeDisabled()
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.screenshot({
    path: testInfo.outputPath('populated-operations-desktop.png'),
    fullPage: true,
  })
  await workspace.getByRole('button', { name: 'Browser', exact: true }).click()
  await expect(
    workspace.getByRole('complementary', { name: 'Browser' }),
  ).toContainText('The Browser is unavailable in the read-only demo.')
  await workspace
    .getByRole('button', { name: 'Back to Board', exact: true })
    .click()
  await page
    .getByRole('link', { name: 'Open Choose queue backend', exact: true })
    .click()
  const discovery = page.getByRole('region', {
    name: 'Choose queue backend',
    exact: true,
  })
  await expect(
    discovery.getByRole('region', { name: 'Decision findings' }),
  ).toContainText('SQLite')
  await page.setViewportSize({ width: 320, height: 800 })
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true)
  await page.screenshot({
    path: testInfo.outputPath('populated-discovery-mobile.png'),
    fullPage: true,
  })
  const csrf = (await (await page.request.get('/api/v1/csrf/')).json())
    .csrfToken
  expect(
    (
      await page.request.post('/api/v1/tasks/', {
        headers: { 'X-CSRFToken': csrf },
        data: { title: 'Forbidden demo mutation' },
      })
    ).status(),
  ).toBe(403)
  for (const endpoint of [
    'projects/',
    'projects/new/',
    'projects/github/',
    'projects/clones/',
  ]) {
    const response = await page.request.post(`/api/v1/${endpoint}`, {
      headers: { 'X-CSRFToken': csrf },
      data: {},
    })
    expect(response.status()).toBe(403)
  }
  await discovery
    .getByRole('button', { name: 'Back to Board', exact: true })
    .click()
  await page.setViewportSize({ width: 1440, height: 1000 })
  await expect(
    page.getByRole('region', { name: 'Operations columns' }),
  ).toBeVisible()
  await expect(
    page.getByRole('region', { name: 'Agent task activity' }),
  ).toHaveCount(0)
  await page
    .getByRole('region', { name: 'Backlog', exact: true })
    .getByRole('link', { name: /^Open / })
    .first()
    .click()
  await expect(page.getByRole('main', { name: 'Task workspace' })).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('shows workflow progress in both views and jumps across tasks with the keyboard', async ({
  page,
}) => {
  await page.goto('/')
  await expect(page.getByRole('article')).toHaveCount(40)
  await expect(page.getByText('Filter', { exact: true })).toHaveCount(0)
  const card = page.getByRole('article', {
    name: 'Choose queue backend',
    exact: true,
  })
  const progress = card.getByRole('list', { name: 'Workflow progress' })
  await expect(card.getByText('Discovery and design review')).toBeVisible()
  await expect(progress.locator('[aria-current="step"]')).toHaveText(
    'Approve findings current',
  )
  await expect(progress.locator('[data-complete="true"]')).toHaveCount(5)
  await expect(progress.getByRole('listitem')).toHaveCount(9)
  await page.getByRole('button', { name: 'List', exact: true }).click()
  await expect(card.getByText('Discovery and design review')).toBeVisible()
  await expect(progress).toBeVisible()
  await page.keyboard.press('Control+k')
  await page
    .getByRole('combobox', { name: /Find tasks/ })
    .fill('Choose queue backend')
  await page.keyboard.press('Enter')
  await expect(
    page.getByRole('region', { name: 'Choose queue backend', exact: true }),
  ).toBeVisible()
})
