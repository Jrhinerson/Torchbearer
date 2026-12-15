import { expect, test } from '@playwright/test'

test('chooses and remembers independent dark and light palettes in Settings', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 760 })
  await page.route('**/api/v1/connections/github/', (route) =>
    route.fulfill({
      json: {
        available: false,
        unavailable_reason: 'GitHub CLI is unavailable',
        account: null,
      },
    }),
  )
  await page.goto('/settings')
  await expect(page.getByText('GitHub CLI is unavailable')).toBeVisible()

  const themes = page.getByRole('region', { name: 'Themes' })
  const mode = themes.getByRole('group', { name: 'Mode' })
  const palette = themes.getByRole('group', { name: 'Palette' })
  const root = page.locator('html')
  const dark = mode.getByRole('radio', { name: 'Dark' })
  const light = mode.getByRole('radio', { name: 'Light' })
  const grove = palette.getByRole('radio', { name: 'Grove Green' })
  const ocean = palette.getByRole('radio', { name: 'Ocean Blue' })

  await expect(dark).toBeChecked()
  await expect(palette.getByRole('radio', { name: 'Neutral' })).toBeChecked()
  await palette.getByText('Grove Green', { exact: true }).click()
  await expect(grove).toBeChecked()
  await expect(root).toHaveCSS('background-color', 'rgb(27, 40, 33)')

  await page.bringToFront()
  await dark.press('ArrowRight')
  await expect(light).toBeFocused()
  await expect(light).toBeChecked()
  await expect(palette.getByRole('radio', { name: 'Neutral' })).toBeChecked()
  await palette.getByText('Ocean Blue', { exact: true }).click()
  await expect(ocean).toBeChecked()
  await expect(root).toHaveCSS('color-scheme', 'light')
  await expect(root).toHaveCSS('background-color', 'rgb(240, 247, 250)')
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute(
    'content',
    '#f0f7fa',
  )
  await expect
    .poll(() =>
      root.evaluate((element) => element.scrollWidth <= window.innerWidth),
    )
    .toBe(true)

  await page.getByRole('link', { name: 'Operations', exact: true }).click()
  await expect(root).toHaveAttribute('data-palette', 'ocean')
  await page.reload()
  await expect(root).toHaveCSS('background-color', 'rgb(240, 247, 250)')
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await expect(light).toBeChecked()
  await expect(ocean).toBeChecked()

  await mode.getByText('Dark', { exact: true }).click()
  await expect(grove).toBeChecked()
  await expect(root).toHaveCSS('background-color', 'rgb(27, 40, 33)')
})

test('opens project and agent settings and restores history', async ({
  page,
}) => {
  await page.goto('/settings')
  const nav = page.getByRole('navigation', { name: 'Settings categories' })
  await nav.getByText('Agents & CLIs').click()
  await expect(page.locator('.agent-health')).toContainText('Codex')
  await nav.getByText('Projects & defaults').click()
  await expect(page.getByText('Manage projects', { exact: true })).toBeVisible()
  await page.goBack()
  await expect(nav.getByText('Agents & CLIs')).toHaveAttribute(
    'aria-current',
    'page',
  )
})
