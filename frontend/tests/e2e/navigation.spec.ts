import { expect, test } from '@playwright/test'

test('navigates between application pages with browser history', async ({
  page,
}) => {
  await page.goto('/')
  const navigation = page.getByRole('navigation', { name: 'Main navigation' })
  const kanban = navigation.getByRole('link', {
    name: 'Operations',
    exact: true,
  })
  const workflows = navigation.getByRole('link', {
    name: 'Workflows',
    exact: true,
  })
  const settings = navigation.getByRole('link', {
    name: 'Settings',
    exact: true,
  })
  await expect(navigation.locator('.desktop-nav-label')).toHaveText([
    'Operations',
    'Workflows',
    'Settings',
  ])
  await expect(kanban).toHaveAttribute('aria-current', 'page')
  await expect(
    page.getByRole('region', { name: 'Operations columns' }),
  ).toBeVisible()

  await workflows.click()
  await expect(page).toHaveURL('/workflows')
  await expect(page).toHaveTitle('Workflows | Torchbearer')
  await expect(
    page.getByRole('heading', { name: 'Workflows', exact: true }),
  ).toBeVisible()
  await expect(workflows).toHaveAttribute('aria-current', 'page')
  await expect(kanban).not.toHaveAttribute('aria-current')
  await expect(
    page.getByRole('region', { name: 'Operations columns' }),
  ).toHaveCount(0)
  await expect(
    page.getByRole('main', { name: 'Workflows', exact: true }),
  ).toBeFocused()

  await settings.click()
  await expect(page).toHaveURL('/settings')
  await expect(
    page.getByRole('heading', { name: 'Settings', exact: true }),
  ).toBeVisible()
  await expect(settings).toHaveAttribute('aria-current', 'page')

  await page.goBack()
  await expect(page).toHaveURL('/workflows')
  await expect(workflows).toHaveAttribute('aria-current', 'page')
  await expect(
    page.getByRole('heading', { name: 'Workflows', exact: true }),
  ).toBeVisible()
  await page.goForward()
  await expect(page).toHaveURL('/settings')
  await expect(settings).toHaveAttribute('aria-current', 'page')

  await kanban.click()
  await expect(page).toHaveURL('/')
  await expect(kanban).toHaveAttribute('aria-current', 'page')
  await expect(
    page.getByRole('button', { name: 'New Task', exact: true }),
  ).toBeEnabled()
  await settings.click()
  await page
    .getByRole('link', { name: 'Torchbearer home', exact: true })
    .click()
  await expect(page).toHaveURL('/')
  await expect(kanban).toHaveAttribute('aria-current', 'page')
})

for (const label of ['Workflows', 'Settings']) {
  test(`opens and refreshes the ${label} page directly`, async ({ page }) => {
    await page.goto(`/${label.toLowerCase()}`)
    await page.reload()
    await expect(page).toHaveTitle(`${label} | Torchbearer`)
    await expect(
      page.getByRole('heading', { name: label, exact: true }),
    ).toBeVisible()
    if (label === 'Workflows') {
      await expect(page.getByRole('article')).toHaveCount(19)
    } else {
      await expect(
        page.getByRole('heading', { name: 'Connections' }),
      ).toBeVisible()
    }
    await expect(
      page
        .getByRole('navigation')
        .getByRole('link', { name: label, exact: true }),
    ).toHaveAttribute('aria-current', 'page')
  })
}

test('returns to the board from a direct link to a missing task', async ({
  page,
}) => {
  await page.goto('/tasks/00000000-0000-0000-0000-000000000000/workspace')
  await expect(page.getByRole('alert')).toContainText('Task not found.')
  await page.getByRole('button', { name: 'Back to Board', exact: true }).click()
  await expect(page).toHaveURL('/')
  await expect(
    page.getByRole('region', { name: 'Operations columns' }),
  ).toBeVisible()
})

test('keeps navigation fixed below the board and keyboard accessible at 320px', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto('/')
  const navigation = page.getByRole('navigation', { name: 'Main navigation' })
  for (const link of await navigation.getByRole('link').all()) {
    await expect(link).toBeVisible()
    const bounds = (await link.boundingBox())!
    expect(bounds.width).toBeGreaterThanOrEqual(44)
    expect(bounds.height).toBeGreaterThanOrEqual(44)
  }
  const projects = page.getByRole('navigation', { name: 'Projects' })
  const toggle = projects.getByRole('button', { name: 'Projects', exact: true })
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  const allProjects = projects.getByRole('link', { name: 'All projects' })
  await expect(allProjects).toBeHidden()
  await toggle.press('Enter')
  await expect(allProjects).toBeVisible()
  await toggle.press('Enter')
  await expect(allProjects).toBeHidden()
  const navBounds = (await navigation.boundingBox())!
  expect(navBounds.y + navBounds.height).toBe(640)

  const workflows = navigation.getByRole('link', {
    name: 'Workflows',
    exact: true,
  })
  await workflows.focus()
  await expect(workflows).toHaveCSS('outline-style', 'solid')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL('/workflows')
  await expect(
    page.getByRole('main', { name: 'Workflows', exact: true }),
  ).toBeFocused()
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true)
})

test('persists the compact sidebar and restores preferences without hijacking typed shortcuts', async ({
  page,
}) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Collapse sidebar' }).click()
  await expect(page.locator('.app-sidebar')).toHaveCSS('width', '64px')
  await page.reload()
  await page.getByRole('button', { name: 'Expand sidebar' }).click()
  await expect(page.locator('.app-sidebar')).toHaveCSS('width', '176px')
  await page.keyboard.press('?')
  await expect(
    page.getByRole('heading', { name: 'Keyboard shortcuts' }),
  ).toBeVisible()
  await page.keyboard.press('g')
  await page.keyboard.press('o')
  await page.keyboard.press('n')
  const dialog = page.getByRole('dialog', { name: 'New task', exact: true })
  await expect(dialog).toBeVisible()
  await dialog.locator('#task-title').pressSequentially('go?')
  await expect(dialog.locator('#task-title')).toHaveValue('go?')
})
