import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { operationsFixture } from './fixtures/operations'

async function openComposer(page: Page) {
  const trigger = page.getByRole('button', { name: 'New Task', exact: true })
  await expect(trigger).toBeEnabled()
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'New task', exact: true })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByLabel('Title', { exact: false })).toBeFocused()
  return dialog
}

test('shows exact totals and keyboard focus across Operations pages', async ({
  page,
}) => {
  const tasks = Array.from({ length: 25 }, (_, index) => ({
    id: `task-${index}`,
    title: `Paginated task ${index}`,
    status: 'backlog',
    routing_mode: 'frontier',
    stage_agents: { plan: 'codex' },
    created_at: '2026-01-01T00:00:00Z',
  }))
  const data = operationsFixture(tasks)
  const first = data.tasks.slice(0, 24)
  const rest = data.tasks.slice(24)
  await page.route('**/api/v1/operations/?**', (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('cursor'))
      return route.fulfill({ json: { ...data, tasks: rest, cursors: {} } })
    if (url.searchParams.has('limit_backlog'))
      return route.fulfill({ json: { ...data, cursors: {} } })
    return route.fulfill({
      json: { ...data, tasks: first, cursors: { backlog: 'next' } },
    })
  })
  await page.goto('/')
  const backlog = page.getByRole('region', { name: 'Backlog', exact: true })
  await expect(backlog.locator('.task-count')).toHaveText('25')
  await expect(backlog.getByRole('article')).toHaveCount(24)
  const more = backlog.getByRole('button', { name: 'Load more Backlog tasks' })
  await more.focus()
  await more.press('Enter')
  await expect(backlog.getByRole('article')).toHaveCount(25)
  await expect(
    backlog.getByRole('link', { name: 'Open Paginated task 24' }),
  ).toBeFocused()
})

test('shows four operations groups and creates a task through the popup', async ({
  page,
}, testInfo) => {
  const title = `Define acceptance criteria ${Date.now()}`
  await page.goto('/')
  await expect(
    page
      .getByRole('region', { name: 'Operations columns' })
      .getByRole('heading', { level: 2 }),
  ).toHaveText(['Backlog', 'Active', 'Needs you', 'Done'])
  await expect(
    page.getByRole('heading', { name: 'Build with intention.' }),
  ).toHaveCount(0)
  await expect(page.getByRole('dialog')).not.toBeVisible()
  const backlog = page.getByRole('region', { name: 'Backlog', exact: true })
  await expect(
    page.getByRole('button', { name: 'New Task', exact: true }),
  ).toBeVisible()
  const dialog = await openComposer(page)
  await dialog.getByLabel('Title', { exact: false }).fill(title)
  await dialog
    .getByLabel('Description', { exact: false })
    .fill('Decide what success looks like before implementation.')
  await dialog.getByRole('button', { name: 'Add to backlog' }).click()
  await expect(dialog).not.toBeVisible()
  await expect(
    page.getByRole('button', { name: 'New Task', exact: true }),
  ).toBeFocused()
  await expect(backlog.getByRole('article', { name: title })).toBeVisible()
  await page.reload()
  await backlog
    .getByRole('link', { name: `Open ${title}`, exact: true })
    .click()
  await expect(
    page.getByRole('region', { name: title, exact: true }),
  ).toContainText('Decide what success looks like')
  await page.getByRole('button', { name: 'Back to Board' }).click()
  await page.screenshot({
    path: testInfo.outputPath('board-desktop.png'),
    fullPage: true,
  })
})

test('supports Cancel, Escape, and close while retaining a draft', async ({
  page,
}) => {
  await page.goto('/')
  const dialog = await openComposer(page)
  await dialog.getByLabel('Title', { exact: false }).fill('Keep this draft')
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await expect(
    page.getByRole('button', { name: 'New Task', exact: true }),
  ).toBeFocused()

  await openComposer(page)
  await expect(dialog.getByLabel('Title', { exact: false })).toHaveValue(
    'Keep this draft',
  )
  await page.keyboard.press('Escape')
  await expect(dialog).not.toBeVisible()
  await expect(
    page.getByRole('button', { name: 'New Task', exact: true }),
  ).toBeFocused()

  await openComposer(page)
  await dialog.getByRole('button', { name: 'Close new task' }).click()
  await expect(dialog).not.toBeVisible()
  await expect(
    page.getByRole('button', { name: 'New Task', exact: true }),
  ).toBeFocused()
  await expect(
    page.getByRole('article', { name: 'Keep this draft' }),
  ).toHaveCount(0)
})

test('opens the editor from the task page and returns to the focused board card', async ({
  page,
}) => {
  await page.goto('/')
  const title = `Edit from the workspace ${Date.now()}`
  const dialog = await openComposer(page)
  await dialog.getByLabel('Title', { exact: false }).fill(title)
  await dialog.getByRole('button', { name: 'Add to backlog' }).click()
  const card = page.getByRole('link', { name: `Open ${title}`, exact: true })
  await expect(card).toContainText('Plan task')
  await card.click()
  await page.getByRole('button', { name: 'Edit task', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Edit task' })
  await expect(editor.getByLabel('Title', { exact: false })).toHaveValue(title)
  await editor.getByRole('button', { name: 'Cancel', exact: true }).click()
  await page.getByRole('button', { name: 'Back to Board' }).click()
  await expect(card).toBeFocused()
})

test('shows the assigned workflow and expands its description on demand', async ({
  page,
}) => {
  await page.goto('/')
  const dialog = await openComposer(page)
  const summary = dialog.locator('.workflow-choice summary')
  const description = dialog.locator('.workflow-choice details p')
  await expect(summary).toContainText('Plan and execute')
  await expect(description).toBeHidden()

  await summary.press('Enter')
  await expect(description).toBeVisible()
  await expect(description).toContainText('Use a short plan')
  await dialog.getByLabel('Work type').selectOption('feature')
  await expect(summary).toContainText('Spec-driven development')
  await expect(description).toBeVisible()
  await expect(description).toContainText('Carry an agreed specification')

  await summary.press('Space')
  await expect(description).toBeHidden()
  await expect(summary).toBeVisible()
})

test('preserves the popup and draft when creation fails', async ({ page }) => {
  await page.route('**/api/v1/work-types/', (route) =>
    route.fulfill({ status: 503, json: { detail: 'Work types unavailable' } }),
  )
  await page.goto('/')
  const dialog = await openComposer(page)
  const title = 'Preserve this draft'
  await dialog.getByLabel('Title', { exact: false }).fill(title)
  const submit = dialog.getByRole('button', { name: 'Add to backlog' })
  const reload = dialog.getByRole('button', { name: 'Reload workflows' })
  await expect(reload).toBeVisible()
  await expect(submit).toBeDisabled()
  await page.unroute('**/api/v1/work-types/')
  await reload.click()
  await expect(
    dialog.getByText('Plan and execute', { exact: true }),
  ).toBeVisible()
  await expect(dialog.getByLabel('Title', { exact: false })).toHaveValue(title)
  await page.route('**/api/v1/tasks/', async (route) => {
    if (route.request().method() === 'POST') {
      await route.fulfill({
        status: 400,
        json: { title: ['Please make the task title more specific.'] },
      })
    } else await route.continue()
  })
  await submit.click()
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('alert')).toHaveText(
    'Please make the task title more specific.',
  )
  await expect(dialog.getByLabel('Title', { exact: false })).toHaveValue(title)
  await expect(page.getByRole('article', { name: title })).toHaveCount(0)
})

test('recovers from a failed initial connection', async ({ page }) => {
  await page.route('**/api/v1/operations/?**', (route) => route.abort('failed'))
  await page.goto('/')
  await expect(page.getByRole('alert')).toContainText(
    'Could not reach the local service',
  )
  await expect(
    page.getByRole('button', { name: 'New Task', exact: true }),
  ).toBeDisabled()
  await page.unroute('**/api/v1/operations/?**')
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(
    page.getByRole('button', { name: 'New Task', exact: true }),
  ).toBeEnabled()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('fits the popup and shows one board column on a narrow screen', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const title = `Plan a focused mobile task ${Date.now()}`
  await page.goto('/')
  await expect(
    page.getByRole('button', { name: /^Needs you/ }),
  ).toHaveAttribute('aria-pressed', 'true')
  const dialog = await openComposer(page)
  await dialog.getByLabel('Title', { exact: false }).fill(title)
  const bounds = await dialog.boundingBox()
  expect(bounds).not.toBeNull()
  expect(bounds!.x).toBeGreaterThanOrEqual(0)
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390)
  await page.screenshot({
    path: testInfo.outputPath('task-popup-mobile.png'),
    fullPage: true,
  })
  await dialog.getByRole('button', { name: 'Add to backlog' }).click()
  await expect(dialog).not.toBeVisible()
  await expect(page.getByRole('button', { name: /^Backlog/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(page.getByRole('article', { name: title })).toBeVisible()
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true)
  const scrollRegion = page.getByRole('region', { name: 'Operations columns' })
  expect(
    await scrollRegion.evaluate(
      (element) => element.scrollWidth > element.clientWidth,
    ),
  ).toBe(false)
  await page.getByRole('button', { name: /^Done/ }).click()
  await expect(page.getByRole('button', { name: /^Done/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(page.locator('[data-stage=done]')).toBeInViewport()
  await page.screenshot({
    path: testInfo.outputPath('board-mobile.png'),
    fullPage: true,
  })
})

test('cancels deletion and then deletes a task persistently', async ({
  page,
}) => {
  const title = `Delete this backlog task ${Date.now()}`
  await page.goto('/')
  const dialog = await openComposer(page)
  await dialog.getByLabel('Title', { exact: false }).fill(title)
  await dialog.getByRole('button', { name: 'Add to backlog' }).click()
  const card = page.getByRole('article', { name: title, exact: true })
  await expect(card).toBeVisible()
  await card.getByRole('link', { name: `Open ${title}`, exact: true }).click()
  page.once('dialog', (prompt) => prompt.dismiss())
  await page.getByRole('button', { name: 'Delete task', exact: true }).click()
  await page.reload()
  await expect(
    page.getByRole('heading', { name: title, exact: true }),
  ).toBeVisible()
  page.once('dialog', (prompt) => prompt.accept())
  await page.getByRole('button', { name: 'Delete task', exact: true }).click()
  await expect(page).toHaveURL('/')
  await expect(card).toHaveCount(0)
  await page.reload()
  await expect(
    page.getByRole('button', { name: 'New Task', exact: true }),
  ).toBeEnabled()
  await expect(card).toHaveCount(0)
})

test('keeps a task when deletion fails and allows retrying', async ({
  page,
}) => {
  const title = `Retry task deletion ${Date.now()}`
  await page.goto('/')
  const dialog = await openComposer(page)
  await dialog.getByLabel('Title', { exact: false }).fill(title)
  await dialog.getByRole('button', { name: 'Add to backlog' }).click()
  const card = page.getByRole('article', { name: title, exact: true })
  await expect(card).toBeVisible()
  await card.getByRole('link', { name: `Open ${title}`, exact: true }).click()
  await page.route('**/api/v1/tasks/*/', (route) =>
    route.fulfill({
      status: 500,
      json: { detail: 'Could not delete this task. Please try again.' },
    }),
  )
  page.once('dialog', (prompt) => prompt.accept())
  await page.getByRole('button', { name: 'Delete task', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveText(
    'Could not delete this task. Please try again.',
  )
  await expect(
    page.getByRole('button', { name: 'Delete task', exact: true }),
  ).toBeEnabled()
  await page.unroute('**/api/v1/tasks/*/')
  page.once('dialog', (prompt) => prompt.accept())
  await page.getByRole('button', { name: 'Delete task', exact: true }).click()
  await expect(page).toHaveURL('/')
  await expect(card).toHaveCount(0)
})

test('starts planning directly from the draft', async ({ page }) => {
  await page.goto('/')
  const composer = await openComposer(page)
  await composer.getByLabel('Title').fill('Plan directly')
  await composer.getByRole('button', { name: /^Project optional/ }).click()
  await composer
    .getByRole('button', {
      name: 'Select Browser fixture repository',
      exact: true,
    })
    .click()
  await composer
    .getByRole('button', { name: /Create & start planning/ })
    .click()
  await expect(
    page.getByRole('region', { name: 'Plan directly', exact: true }),
  ).toBeVisible()
})

test('reorders only backlog cards and folds completed work', async ({
  page,
}) => {
  const data = operationsFixture(
    ['First', 'Second', 'Third', 'Finished'].map((title, i) => ({
      id: 'card-' + i,
      title,
      status: i === 3 ? 'final_approval' : 'backlog',
      routing_mode: 'frontier',
      stage_agents: { plan: 'codex' },
      completed_at: i === 3 ? '2026-01-01' : null,
      updated_at: '2026-01-01',
    })),
  )
  await page.route('**/api/v1/operations/?**', (route) =>
    route.fulfill({ json: data }),
  )
  await page.goto('/')
  const first = page.getByRole('link', { name: 'Open First' })
  const others = page.locator('[data-stage="backlog"] h3')
  await first.press('Space')
  await first.press('ArrowDown')
  await first.press('Space')
  await expect(others).toHaveText(['Second', 'First', 'Third'])
  await page.reload()
  await expect(others).toHaveText(['Second', 'First', 'Third'])
  await first.dragTo(page.getByRole('link', { name: 'Open Third' }))
  await expect(others).toHaveText(['Second', 'Third', 'First'])
  await first.press('Space')
  await first.press('ArrowUp')
  await first.press('Escape')
  await expect(others).toHaveText(['Second', 'Third', 'First'])
  await page.getByRole('button', { name: 'Collapse Done' }).click()
  await expect(page.getByRole('link', { name: 'Open Finished' })).toBeHidden()
  await page.getByRole('button', { name: 'Expand Done' }).click()
  await expect(page.getByRole('link', { name: 'Open Finished' })).toBeVisible()
})
