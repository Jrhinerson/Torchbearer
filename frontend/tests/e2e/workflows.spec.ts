import { expect, test } from '@playwright/test'
import type { WorkType } from '../../src/features/workflows/api'

test('browses skills and keeps the selected tab in browser history', async ({
  page,
}) => {
  await page.goto('/workflows?tab=skills')
  const skillsTab = page.getByRole('tab', { name: 'Skills', exact: true })
  const assignmentsTab = page.getByRole('tab', {
    name: 'Assignments',
    exact: true,
  })
  const mapTab = page.getByRole('tab', { name: 'Workflow map', exact: true })
  const panel = page.getByRole('tabpanel', { name: 'Skills', exact: true })
  const search = panel.getByRole('searchbox', { name: 'Search skills' })
  const skills = panel.getByRole('list', { name: 'Available skills' })
  await expect(skills.getByRole('listitem')).toHaveCount(16)
  await search.fill('grill')
  await expect(skills.getByRole('heading')).toHaveText([
    'grill-with-docs',
    'grilling',
  ])
  await search.fill('failing test at a public interface')
  await expect(skills.getByRole('listitem')).toHaveCount(1)
  await expect(skills.getByRole('heading')).toHaveText('tdd')
  await search.fill('unmatched skill')
  await expect(panel.getByText('No skills match your search.')).toBeVisible()

  await skillsTab.focus()
  await page.keyboard.press('ArrowRight')
  await expect(assignmentsTab).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(mapTab).toBeFocused()
  await page.keyboard.press('End')
  await expect(skillsTab).toBeFocused()
  await page.keyboard.press('Home')
  await expect(assignmentsTab).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect(skillsTab).toBeFocused()
  await page.goBack()
  await expect(assignmentsTab).toHaveAttribute('aria-selected', 'true')
  await page.goForward()
  await page.reload()
  await expect(skillsTab).toHaveAttribute('aria-selected', 'true')
  await expect(skills.getByRole('listitem')).toHaveCount(16)
})

test('recovers from a skills catalogue load error on a narrow screen', async ({
  page,
}) => {
  const route = '**/api/v1/workflows/skills/'
  await page.route(route, (request) =>
    request.fulfill({
      status: 503,
      json: { detail: 'Skills temporarily unavailable.' },
    }),
  )
  await page.setViewportSize({ width: 320, height: 700 })
  await page.goto('/workflows?tab=skills')
  const panel = page.getByRole('tabpanel', { name: 'Skills', exact: true })
  await expect(panel.getByRole('alert')).toContainText(
    'Skills temporarily unavailable.',
  )
  await page.unroute(route)
  await panel.getByRole('button', { name: 'Try again', exact: true }).click()
  await expect(
    panel.getByRole('heading', { name: 'tdd', exact: true }),
  ).toBeVisible()
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%'
  })
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(321)
})

test.afterEach(async ({ request }) => {
  const response = await request.get('/api/v1/work-types/')
  const workTypes: WorkType[] = await response.json()
  for (const workType of workTypes) {
    if (workType.assigned_workflow === workType.recommended_workflow) continue
    const { csrfToken } = await (await request.get('/api/v1/csrf/')).json()
    const reset = await request.patch(`/api/v1/work-types/${workType.key}/`, {
      headers: { 'X-CSRFToken': csrfToken },
      data: {
        assigned_workflow: workType.recommended_workflow,
        revision: workType.revision,
      },
    })
    expect(reset.ok()).toBe(true)
  }
})

test('lists work types alphabetically and searches assignments', async ({
  page,
}) => {
  await page.goto('/workflows')
  await expect(page.getByRole('article')).toHaveCount(19)
  await expect(page.getByText('15 workflows', { exact: true })).toBeVisible()
  await expect(
    page.getByRole('main').getByRole('heading', { level: 2 }),
  ).toHaveText([
    'Accessibility improvement',
    'API / external integration',
    'Architecture / system design',
    'Bug / regression',
    'Build / CI / developer tooling',
    'Business rules / complex application logic',
    'Database schema / data migration',
    'Dependency / framework / runtime upgrade',
    'Documentation',
    'Feature / enhancement',
    'Infrastructure / configuration / release',
    'Performance / scalability',
    'Production incident / emergency fix',
    'Refactoring / code health',
    'Research / technical spike / prototype',
    'Security vulnerability / hardening',
    'Small change / routine maintenance',
    'Testing / QA improvement',
    'UI / UX change',
  ])
  await expect(page.getByText('Workflow details', { exact: true })).toHaveCount(
    0,
  )
  for (const [workType, workflow] of [
    ['Documentation', 'plan-execute'],
    ['API / external integration', 'spec-driven'],
    ['Architecture / system design', 'timeboxed-discovery'],
    ['Research / technical spike / prototype', 'timeboxed-discovery'],
  ]) {
    await expect(
      page
        .getByRole('article', { name: workType, exact: true })
        .getByRole('combobox'),
    ).toHaveValue(workflow)
  }
  const bug = page.getByRole('article', {
    name: 'Bug / regression',
    exact: true,
  })
  await expect(bug.getByRole('combobox')).toHaveValue('diagnose-regression')
  await expect(bug.getByText('9 steps · 4 approvals')).toBeVisible()
  await expect(
    page
      .getByRole('article', { name: 'Documentation', exact: true })
      .getByText('8 steps · 4 approvals'),
  ).toBeVisible()
  const search = page.getByRole('searchbox')
  await search.fill('regression')
  await expect(bug).toBeVisible()
  await expect(
    page.getByRole('article', { name: 'Documentation', exact: true }),
  ).not.toBeVisible()
  await search.fill('documentation')
  await expect(
    page.getByRole('article', { name: 'Documentation', exact: true }),
  ).toBeVisible()
  await expect(bug).not.toBeVisible()
  await search.fill('discovery and design review')
  await expect(page.getByRole('article')).toHaveCount(2)
  await expect(
    page.getByRole('article', {
      name: 'Architecture / system design',
      exact: true,
    }),
  ).toBeVisible()
  await expect(
    page.getByRole('article', {
      name: 'Research / technical spike / prototype',
      exact: true,
    }),
  ).toBeVisible()
  await search.fill('no-such-work-type')
  await expect(page.getByText('No work types match your search.')).toBeVisible()
  await search.fill('')
  await expect(bug).toBeVisible()
})

test('recovers from catalogue load errors', async ({ page }) => {
  await page.route('**/api/v1/work-types/', (route) =>
    route.fulfill({
      status: 503,
      json: { detail: 'Catalogue temporarily unavailable.' },
    }),
  )
  await page.goto('/workflows')
  await expect(page.getByRole('alert')).toContainText(
    'Catalogue temporarily unavailable.',
  )
  await page.unroute('**/api/v1/work-types/')
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByRole('article')).toHaveCount(19)
})

test('fills the content width and stays readable at narrow widths', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 })
  await page.goto('/workflows')
  const cards = page.getByRole('article')
  await expect(cards).toHaveCount(19)
  for (const width of [1600, 1920, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    const first = (await cards.nth(0).boundingBox())!
    const next = (await cards.nth(1).boundingBox())!
    expect(next.x).toBeGreaterThan(first.x + first.width)
    expect(next.y).toBe(first.y)
    const grid = (await page
      .getByRole('list', { name: 'Work types' })
      .boundingBox())!
    const content = (await page.getByRole('main').boundingBox())!
    expect(grid.width).toBeGreaterThan(content.width - 80)
  }
  await page.setViewportSize({ width: 320, height: 700 })
  const firstNarrow = (await cards.nth(0).boundingBox())!
  const secondNarrow = (await cards.nth(1).boundingBox())!
  expect(Math.abs(firstNarrow.x - secondNarrow.x)).toBeLessThan(1)
  expect(secondNarrow.y).toBeGreaterThanOrEqual(
    firstNarrow.y + firstNarrow.height,
  )
  for (const fontSize of ['100%', '200%']) {
    await page.evaluate((value) => {
      document.documentElement.style.fontSize = value
    }, fontSize)
    const overflow = await page.evaluate(() =>
      [...document.querySelectorAll('body *')]
        .filter(
          (element) =>
            element.getBoundingClientRect().right > window.innerWidth + 1,
        )
        .map((element) => `${element.tagName}.${element.className}`),
    )
    expect(overflow).toEqual([])
  }
})

test('reassigns, cancels, restores recommendations, and persists after refresh', async ({
  page,
}) => {
  await page.goto('/workflows')
  const bug = page.getByRole('article', {
    name: 'Bug / regression',
    exact: true,
  })
  const select = bug.getByRole('combobox')
  const save = bug.getByRole('button', { name: 'Save', exact: true })
  await expect(select.getByRole('option')).toHaveCount(15)
  await expect(save).toHaveCount(0)
  await select.selectOption('test-driven')
  await expect(bug.getByText('Unsaved change', { exact: true })).toBeVisible()
  await bug.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(select).toHaveValue('diagnose-regression')
  await select.selectOption('test-driven')
  await page.getByRole('searchbox').fill('no-such-type')
  await page.getByRole('searchbox').fill('')
  await expect(select).toHaveValue('test-driven')
  await expect(
    bug.getByText('Save to assign Test-driven development to this work type.', {
      exact: true,
    }),
  ).toBeVisible()
  await save.click()
  await expect(bug.getByRole('status')).toHaveText('Assignment saved.')
  await expect(
    bug.getByText('Custom assignment', { exact: true }),
  ).toBeVisible()
  await page.reload()
  await expect(select).toHaveValue('test-driven')
  await expect(
    page
      .getByRole('article', { name: 'Feature / enhancement', exact: true })
      .getByRole('combobox'),
  ).toHaveValue('spec-driven')
  await bug.getByRole('button', { name: 'Use recommended workflow' }).click()
  await expect(select).toHaveValue('diagnose-regression')
  await expect(
    bug.getByText('Assigned: Test-driven development', { exact: true }),
  ).toBeVisible()
  await page.reload()
  await expect(select).toHaveValue('test-driven')
  await bug.getByRole('button', { name: 'Use recommended workflow' }).click()
  await save.click()
  await expect(bug.getByRole('status')).toHaveText('Assignment saved.')
  await page.reload()
  await expect(select).toHaveValue('diagnose-regression')
})

test('retains a failed selection and disables duplicate saves while retrying', async ({
  page,
}) => {
  await page.goto('/workflows')
  const bug = page.getByRole('article', {
    name: 'Bug / regression',
    exact: true,
  })
  await bug.getByRole('combobox').selectOption('test-driven')
  await page.route('**/api/v1/work-types/bug/', (route) =>
    route.fulfill({
      status: 503,
      json: { detail: 'Could not save right now.' },
    }),
  )
  await bug.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(bug.getByRole('alert')).toContainText(
    'Could not save right now.',
  )
  await expect(bug.getByRole('combobox')).toHaveValue('test-driven')
  await page.unroute('**/api/v1/work-types/bug/')
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/api/v1/work-types/bug/', async (route) => {
    await gate
    await route.continue()
  })
  try {
    await bug.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(
      bug.getByRole('button', { name: 'Saving…', exact: true }),
    ).toBeDisabled()
    await expect(bug.getByRole('combobox')).toBeDisabled()
    await expect(
      bug.getByRole('button', { name: 'Cancel', exact: true }),
    ).toBeDisabled()
  } finally {
    release()
  }
  await expect(bug.getByRole('status')).toHaveText('Assignment saved.')
})

test('resolves conflicting saves across two tabs without losing the selection', async ({
  page,
  context,
}) => {
  await page.goto('/workflows')
  const other = await context.newPage()
  try {
    await other.goto('/workflows')
    const first = page.getByRole('article', {
      name: 'Feature / enhancement',
      exact: true,
    })
    const second = other.getByRole('article', {
      name: 'Feature / enhancement',
      exact: true,
    })
    await expect(second.getByRole('combobox')).toHaveValue('spec-driven')
    await first.getByRole('combobox').selectOption('test-driven')
    await first.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(first.getByRole('status')).toHaveText('Assignment saved.')
    await second.getByRole('combobox').selectOption('plan-execute')
    await second.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(second.getByRole('alert')).toContainText('changed elsewhere')
    await expect(
      second.getByRole('button', { name: 'Save', exact: true }),
    ).toBeDisabled()
    await expect(second.getByRole('combobox')).toHaveValue('plan-execute')
    await second.getByRole('button', { name: 'Reload assignment' }).click()
    await expect(
      second.getByText('Assigned: Test-driven development', { exact: true }),
    ).toBeVisible()
    await expect(second.getByRole('combobox')).toHaveValue('plan-execute')
    await second.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(second.getByRole('status')).toHaveText('Assignment saved.')
    await page.reload()
    await expect(first.getByRole('combobox')).toHaveValue('plan-execute')
  } finally {
    await other.close()
  }
})

test('supports keyboard reassignment and captures the management layout', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1600, height: 1000 })
  await page.goto('/workflows')
  const maintenance = page.getByRole('article', {
    name: 'Small change / routine maintenance',
    exact: true,
  })
  const select = maintenance.getByRole('combobox')
  await select.focus()
  await expect(select).toHaveCSS('outline-style', 'solid')
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowDown')
  await expect(select).toHaveValue('spec-driven')
  await page.keyboard.press('Tab')
  await expect(
    maintenance.getByRole('button', { name: 'Save', exact: true }),
  ).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(maintenance.getByRole('status')).toHaveText('Assignment saved.')
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.screenshot({ path: testInfo.outputPath('workflows-desktop.png') })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.screenshot({ path: testInfo.outputPath('workflows-mobile.png') })
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true)
  const first = page.getByRole('article').first()
  await first.getByRole('button', { name: /^Edit workflow/ }).click()
  await expect(page.getByRole('tab', { name: 'Workflow map' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
})

test('saves pending changes across filters', async ({ page }) => {
  await page.goto('/workflows')
  const rows = page.getByRole('article')
  const first = rows.nth(0).getByRole('combobox')
  const second = rows.nth(1).getByRole('combobox')
  await first.selectOption('plan-execute')
  await second.selectOption('plan-execute')
  await page.getByRole('searchbox').fill('accessibility')
  await page.getByRole('button', { name: 'Save 2 changes' }).click()
  await expect(page.getByText('Saved 2 assignments.')).toBeVisible()
  await page.reload()
  await expect(first).toHaveValue('plan-execute')
  await expect(second).toHaveValue('plan-execute')
})
