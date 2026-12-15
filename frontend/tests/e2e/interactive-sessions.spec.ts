import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

async function start(page: Page, title: string, description: string) {
  const csrf = await page.request.get('/api/v1/csrf/')
  const { csrfToken } = await csrf.json()
  const headers = { 'X-CSRFToken': csrfToken }
  const projectsResponse = await page.request.get('/api/v1/projects/')
  expect(projectsResponse.ok()).toBeTruthy()
  const projects: { id: string; name: string }[] = await projectsResponse.json()
  const project = projects.find(
    (item) => item.name === 'Browser fixture repository',
  )
  expect(project).toBeTruthy()
  const created = await page.request.post('/api/v1/tasks/', {
    headers,
    data: { title, description, project_id: project?.id, work_type: 'feature' },
  })
  expect(created.ok(), await created.text()).toBeTruthy()
  const task: { id: string; revision: number } = await created.json()
  const started = await page.request.post(`/api/v1/tasks/${task.id}/actions/`, {
    headers,
    data: { action: 'start', revision: task.revision },
  })
  expect(started.ok(), await started.text()).toBeTruthy()
  return task.id
}

test('streams, steers, answers a question and runs two task worktrees', async ({
  page,
}, testInfo) => {
  test.skip(
    process.env.TORCHBEARER_TEST_NATIVE !== '1',
    'Uses the native App Server fixture.',
  )
  await page.setViewportSize({ width: 1440, height: 1000 })
  const firstTitle = 'Plan the workspace release'
  const secondTitle = 'Review the onboarding flow'
  const first = await start(
    page,
    firstTitle,
    'Plan a safe rollout with clear validation steps.',
  )
  const second = await start(
    page,
    secondTitle,
    'Check the onboarding workflow in a separate worktree.',
  )
  await page.goto(`/tasks/${first}/workspace`)
  const question = page.getByRole('region', { name: 'Codex has a question' })
  await expect(question).toBeVisible()
  await expect(page.getByText('I’m checking the workspace.')).toBeVisible()
  const composer = page.getByRole('textbox', {
    name: 'Message your planning agent',
  })
  await composer.fill('Keep the rollout reversible.')
  await page.getByRole('button', { name: 'Steer now' }).click()
  await expect(
    page.getByText('You steered this reply', { exact: true }),
  ).toBeAttached()
  await expect(
    page.getByText('Keep the rollout reversible.', { exact: true }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Reference file' }).click()
  await page
    .getByRole('textbox', { name: 'Workspace file path' })
    .fill('README.md')
  await page.getByRole('button', { name: 'Add file', exact: true }).click()
  await expect(
    page.getByRole('list', { name: 'Attached context' }),
  ).toContainText('README.md')
  await composer.fill('List the checks for a clean install.')
  await page.getByRole('button', { name: 'Queue message' }).click()
  await expect(
    page.getByRole('list', { name: 'Conversation follow-ups' }),
  ).toContainText('List the checks for a clean install.')
  await page.getByRole('button', { name: 'Workflow stages' }).click()
  await expect(page.locator('.workspace-flow')).toBeVisible()
  await page.screenshot({
    path: testInfo.outputPath('interactive-workspace.png'),
  })

  const board = await page.context().newPage()
  await board.setViewportSize({ width: 1440, height: 1000 })
  await board.goto('/')
  const active = board.getByRole('region', { name: 'Active', exact: true })
  await expect(active.getByRole('article', { name: firstTitle })).toContainText(
    'Running',
  )
  await expect(
    active.getByRole('article', { name: secondTitle }),
  ).toContainText('Running')
  await board.screenshot({
    path: testInfo.outputPath('parallel-active-tasks.png'),
  })
  await board.close()

  await question.getByRole('combobox').selectOption('Windows and macOS')
  await question.getByRole('button', { name: 'Send answer' }).click()
  await expect(
    page
      .getByRole('listitem', { name: 'Plan · Codex · Run 2' })
      .getByText('Turn 2 is ready for review'),
  ).toBeVisible()
  await page.goto(`/tasks/${second}/workspace`)
  await expect(
    page.getByRole('region', { name: 'Codex has a question' }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Stop reply' }).click()
  await expect(page.getByText('Reply stopped.')).toBeVisible()
})
