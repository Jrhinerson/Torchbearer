import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { WorkflowGraphDetail } from '../../src/features/workflows/api'

const planMap = '/workflows?tab=map&workflow=plan-execute'
const graphPath = '/api/v1/workflows/plan-execute/graph/'
const skillName = 'tdd'
let original: WorkflowGraphDetail

test.beforeEach(async ({ request }) => {
  original = await (await request.get(graphPath)).json()
})

test.afterEach(async ({ request }) => {
  const detail: WorkflowGraphDetail = await (
    await request.get(graphPath)
  ).json()
  if (detail.revision === original.revision) return
  const { csrfToken } = await (await request.get('/api/v1/csrf/')).json()
  const reset = await request.patch(graphPath, {
    headers: { 'X-CSRFToken': csrfToken },
    data: {
      graph: original.graph,
      revision: detail.revision,
      skill_ids: original.skill_ids,
    },
  })
  expect(reset.ok()).toBe(true)
})

function skillSection(page: Page) {
  return page.getByRole('region', { name: 'Step skills', exact: true })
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

test('shows skill controls only within individual steps', async ({
  page,
  request,
}) => {
  await page.goto(planMap)
  const scope = page.locator('.react-flow__node[data-id="scope"]')
  await scope.click()
  const inspector = page.getByRole('complementary', { name: '01 Define scope' })
  const stepSkills = inspector.getByRole('list', { name: 'Step skills' })
  const workflowSkills = page
    .getByRole('tabpanel', { name: 'Workflow map' })
    .getByRole('region', { name: 'Skills', exact: true })

  await expect(stepSkills.getByRole('listitem')).toHaveText([
    'grilling',
    'to-spec',
  ])
  await expect(workflowSkills).toHaveCount(0)
  await addSkill(page, skillName, 'failing test at a public interface')
  await expect(workflowSkills).toHaveCount(0)
  await saveWorkflow(page)
  await page.reload()
  await scope.click()
  await expect(stepSkills.getByRole('listitem')).toHaveText([
    'grilling',
    skillName,
    'to-spec',
  ])
  const saved: WorkflowGraphDetail = await (await request.get(graphPath)).json()
  expect(saved.skill_ids).toEqual(original.skill_ids)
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

test('compares conflicting step skills before keeping a draft', async ({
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
    const comparison = other.locator('.workflow-comparison')
    const comparedScope = comparison.getByText('Define scope', { exact: true })
    await comparedScope.nth(0).click()
    await comparedScope.nth(1).click()
    await expect(
      comparison.getByRole('heading', { name: 'Skills', exact: true }),
    ).toHaveCount(0)
    const comparedSkills = comparison.getByRole('list', { name: 'Step skills' })
    await expect(comparedSkills.nth(0).getByRole('listitem')).toHaveText([
      'grilling',
      'research',
      'to-spec',
    ])
    await expect(comparedSkills.nth(1).getByRole('listitem')).toHaveText([
      'grilling',
      skillName,
      'to-spec',
    ])
    await other
      .getByRole('button', { name: 'Keep draft against latest revision' })
      .click()
    await saveWorkflow(other)
    await other.reload()
    await other.locator('.react-flow__node[data-id="scope"]').click()
    await expect(
      other
        .getByRole('complementary', { name: '01 Define scope' })
        .getByRole('list', { name: 'Step skills' })
        .getByRole('listitem'),
    ).toHaveText(['grilling', skillName, 'to-spec'])
  } finally {
    await other.close()
  }
})
