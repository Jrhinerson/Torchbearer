import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { WorkflowGraphDetail } from '../../src/features/workflows/api'

const planMap = '/workflows?tab=map&workflow=plan-execute'
const skillName = 'tdd'
const workflows = ['plan-execute', 'spec-driven']
const originalSkills = new Map<string, string[]>()

test.beforeEach(async ({ request }) => {
  for (const key of workflows) {
    const detail: WorkflowGraphDetail = await (
      await request.get(`/api/v1/workflows/${key}/graph/`)
    ).json()
    originalSkills.set(key, detail.skill_ids)
  }
})

test.afterEach(async ({ request }) => {
  for (const key of workflows) {
    const path = `/api/v1/workflows/${key}/graph/`
    const detail: WorkflowGraphDetail = await (await request.get(path)).json()
    const initial = originalSkills.get(key)
    if (
      !initial ||
      JSON.stringify(detail.skill_ids) === JSON.stringify(initial)
    )
      continue
    const { csrfToken } = await (await request.get('/api/v1/csrf/')).json()
    const reset = await request.patch(path, {
      headers: { 'X-CSRFToken': csrfToken },
      data: {
        graph: detail.graph,
        revision: detail.revision,
        skill_ids: initial,
      },
    })
    expect(reset.ok()).toBe(true)
  }
})

function skillSection(page: Page) {
  return page.getByRole('region', { name: 'Skills', exact: true })
}

async function addSkill(page: Page, name: string, query = name) {
  await page.getByRole('button', { name: 'Edit workflow', exact: true }).click()
  const section = skillSection(page)
  await section.getByRole('button', { name: 'Add skill', exact: true }).click()
  await section
    .getByRole('searchbox', { name: 'Search available skills' })
    .fill(query)
  await section
    .getByRole('button', { name: `Add ${name}`, exact: true })
    .click()
  await expect(section.getByRole('searchbox')).toBeFocused()
  await expect(
    section.getByRole('list', { name: 'Attached skills' }),
  ).toContainText(name)
  await expect(
    section.getByRole('button', { name: `Add ${name}`, exact: true }),
  ).toHaveCount(0)
}

async function saveWorkflow(page: Page) {
  await page.getByRole('button', { name: 'Save workflow', exact: true }).click()
  await expect(page.getByText('Workflow saved.', { exact: true })).toBeVisible()
}

test('adds and removes skills independently across workflows', async ({
  page,
}) => {
  await page.goto(planMap)
  const workflow = page.getByRole('combobox', { name: 'Workflow', exact: true })
  const section = skillSection(page)
  const attached = section.getByRole('list', { name: 'Attached skills' })
  await expect(attached).toHaveText('handoff')
  await addSkill(page, skillName, 'failing test at a public interface')
  await saveWorkflow(page)
  await workflow.selectOption('spec-driven')
  await expect(attached).toHaveText('handoff')
  await addSkill(page, skillName, 'tdd')
  await saveWorkflow(page)

  await workflow.selectOption('plan-execute')
  await page.getByRole('button', { name: 'Edit workflow', exact: true }).click()
  await section
    .getByRole('button', { name: `Remove ${skillName}`, exact: true })
    .click()
  await saveWorkflow(page)
  await page.reload()
  await expect(attached).toHaveText('handoff')

  await workflow.selectOption('spec-driven')
  await expect(section.getByText(skillName, { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Edit workflow', exact: true }).click()
  await section
    .getByRole('button', { name: `Remove ${skillName}`, exact: true })
    .click()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(section.getByText(skillName, { exact: true })).toBeVisible()
})

test('guards skill drafts and keeps them after a failed save', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 780 })
  await page.goto(planMap)
  await addSkill(page, skillName)
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(321)
  await page.getByRole('tab', { name: 'Skills', exact: true }).click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Keep editing' })
    .click()
  await expect(page).toHaveURL(/tab=map/)

  const path = '**/api/v1/workflows/plan-execute/graph/'
  await page.route(path, (route) =>
    route.request().method() === 'PATCH'
      ? route.fulfill({
          status: 503,
          json: { detail: 'Saving temporarily unavailable.' },
        })
      : route.continue(),
  )
  await page.getByRole('button', { name: 'Save workflow', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText(
    'Saving temporarily unavailable.',
  )
  await expect(
    skillSection(page).getByRole('button', { name: `Remove ${skillName}` }),
  ).toBeVisible()
  await page.unroute(path)
  await saveWorkflow(page)
})

test('compares conflicting workflow skills before keeping a draft', async ({
  page,
  context,
}) => {
  const other = await context.newPage()
  try {
    await page.goto(planMap)
    await other.goto(planMap)
    await addSkill(page, 'research')
    await addSkill(other, skillName)
    await saveWorkflow(page)
    await other
      .getByRole('button', { name: 'Save workflow', exact: true })
      .click()
    await expect(other.getByRole('alert')).toContainText('changed elsewhere')
    await other.getByRole('button', { name: 'Load latest to compare' }).click()
    const comparedSkills = other
      .locator('.workflow-comparison')
      .getByRole('list', { name: 'Attached skills' })
    await expect(comparedSkills.nth(0).getByRole('listitem')).toHaveText([
      'handoff',
      'research',
    ])
    await expect(comparedSkills.nth(1).getByRole('listitem')).toHaveText([
      'handoff',
      skillName,
    ])
    await other
      .getByRole('button', { name: 'Keep draft against latest revision' })
      .click()
    await saveWorkflow(other)
    await other.reload()
    await expect(
      skillSection(other)
        .getByRole('list', { name: 'Attached skills' })
        .getByRole('listitem'),
    ).toHaveText(['handoff', skillName])
  } finally {
    await other.close()
  }
})
