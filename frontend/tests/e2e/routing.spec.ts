import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'

test.setTimeout(90000)

async function backlog(
  page: Page,
  title: string,
  mode = 'frontier',
  frontier = 'codex',
) {
  await page.getByRole('button', { name: 'New Task', exact: true }).click()
  const composer = page.getByRole('dialog', { name: 'New task', exact: true })
  await composer.getByLabel('Title', { exact: false }).fill(title)
  await composer.getByText(/Customize/).click()
  await composer.getByLabel('Approach', { exact: true }).selectOption(mode)
  if (mode !== 'local_only')
    await composer
      .getByLabel('Frontier agent', { exact: true })
      .selectOption(frontier)
  await composer.getByRole('button', { name: /^Project optional/ }).click()
  await composer
    .getByRole('button', {
      name: 'Select Browser fixture repository',
      exact: true,
    })
    .click()
  await composer.getByRole('button', { name: 'Add to backlog' }).click()
  const card = page.getByRole('article', {
    name: title,
    exact: true,
    includeHidden: true,
  })
  const backlogTab = page.getByRole('button', { name: /^Backlog \d/ })
  if (await backlogTab.isVisible()) await backlogTab.click()
  await expect(card).toBeVisible()
  return card
}

async function start(page: Page, card: Locator, title: string) {
  await card.getByRole('link', { name: `Open ${title}`, exact: true }).click()
  const workspace = page.getByRole('region', { name: title, exact: true })
  await workspace
    .getByRole('button', { name: 'Start planning', exact: true })
    .click()
  return workspace
}

async function advance(review: Locator, name: string) {
  const button = review.getByRole('button', { name, exact: true })
  await expect(button).toBeEnabled({ timeout: 20000 })
  await button.click()
}

async function expectRoutingOptions(dialog: Locator) {
  await expect(dialog.getByLabel('Approach').locator('option')).toHaveText([
    'Frontier',
    'Local Only',
  ])
  const buttons = dialog
    .getByRole('group', { name: 'Agent routing' })
    .getByRole('button')
  const labels = [
    'Codex',
    'Claude Code',
    'Antigravity',
    'OpenCode',
    'Local only',
  ]
  await expect(buttons).toHaveCount(labels.length)
  for (const [index, label] of labels.entries())
    await expect(buttons.nth(index)).toHaveAccessibleName(label)
}

test('defaults to Frontier and Codex and edits only the chosen Backlog task', async ({
  page,
}) => {
  await page.goto('/')
  await expect(page.getByLabel(/^Agent for /)).toHaveCount(0)
  await page.getByRole('button', { name: 'New Task', exact: true }).click()
  const composer = page.getByRole('dialog', { name: 'New task', exact: true })
  await expectRoutingOptions(composer)
  await expect(composer.getByLabel('Approach', { exact: true })).toHaveValue(
    'frontier',
  )
  await expect(
    composer.getByLabel('Frontier agent', { exact: true }),
  ).toHaveValue('codex')
  await expect(
    composer.getByLabel('Frontier agent').locator('option'),
  ).toHaveText([
    'Codex',
    'Claude Code',
    /^Antigravity(?: — Not installed)?$/,
    /^OpenCode(?: — Not installed)?$/,
  ])
  await composer.getByRole('button', { name: 'Cancel', exact: true }).click()
  const title = `Editable routing ${Date.now()}`
  const card = await backlog(page, title, 'frontier')
  const otherTitle = `Independent routing ${Date.now()}`
  await backlog(page, otherTitle, 'frontier', 'claude')
  await expect(card.getByLabel('Approach')).toHaveCount(0)
  await expect(card.getByLabel('Repository', { exact: true })).toHaveCount(0)
  await expect(card.getByText('Edit routing', { exact: true })).toHaveCount(0)
  await expect(
    card.getByRole('button', { name: 'Add repository', exact: true }),
  ).toHaveCount(0)
  const draftTitle = 'Keep this new task draft'
  await page.getByRole('button', { name: 'New Task', exact: true }).click()
  await composer.getByLabel('Title').fill(draftTitle)
  await composer.getByRole('button', { name: 'Cancel', exact: true }).click()
  await card.getByRole('link', { name: `Open ${title}`, exact: true }).click()
  await page.getByRole('button', { name: 'Edit task', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Edit task', exact: true })
  await expectRoutingOptions(editor)
  const revisedTitle = `Updated ${title}`
  const revisedDescription =
    'Save these details along with routing and checkout.'
  await expect(editor.getByLabel('Title')).toHaveValue(title)
  await expect(
    editor.getByRole('button', { name: 'Save changes' }),
  ).toBeDisabled()
  await editor.getByLabel('Title').fill(revisedTitle)
  await editor.getByLabel('Description').fill(revisedDescription)
  await editor.getByLabel('Checkout').selectOption('local')
  await editor.getByLabel('Work type').selectOption('bug')
  await editor
    .getByLabel('Approach', { exact: true })
    .selectOption('local_only')
  await expect(editor.getByLabel('Frontier agent')).toHaveCount(0)
  await editor.getByRole('button', { name: 'Save changes' }).click()
  await expect(editor).toHaveCount(0)
  await expect(
    page.getByRole('heading', { name: revisedTitle, exact: true }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Back to Board' }).click()
  const updatedCard = page.getByRole('link', {
    name: `Open ${revisedTitle}`,
    exact: true,
  })
  await expect(updatedCard).toBeFocused()
  await page.getByRole('button', { name: 'New Task', exact: true }).click()
  await expect(composer.getByLabel('Title')).toHaveValue(draftTitle)
  await composer.getByRole('button', { name: 'Cancel', exact: true }).click()
  await page.reload()
  await updatedCard.click()
  await page.getByRole('button', { name: 'Edit task', exact: true }).click()
  await expect(editor.getByLabel('Checkout')).toHaveValue('local')
  await expect(editor.getByLabel('Work type')).toHaveValue('bug')
  await expect(editor.getByLabel('Description')).toHaveValue(revisedDescription)
  await editor.getByRole('button', { name: 'Use project defaults' }).click()
  await expect(editor.getByLabel('Approach')).toHaveValue('frontier')
  await expect(editor.getByLabel('Work type')).toHaveValue('maintenance')
  await editor.getByRole('button', { name: 'Cancel', exact: true }).click()
  await page.getByRole('button', { name: 'Edit task', exact: true }).click()
  await expect(editor.getByLabel('Work type')).toHaveValue('bug')
  await editor
    .getByRole('checkbox', { name: 'Refresh workflow on save' })
    .check()
  const refresh = page.waitForRequest(
    (request) =>
      request.method() === 'PATCH' && request.url().includes('/api/v1/tasks/'),
  )
  await editor.getByRole('button', { name: 'Save changes' }).click()
  expect((await refresh).postDataJSON()).toMatchObject({
    refresh_workflow: true,
  })
  await expect(editor).toHaveCount(0)
  await page.getByRole('button', { name: 'Back to Board' }).click()
  await expect(
    page
      .getByRole('article', { name: otherTitle, exact: true })
      .getByRole('img', { name: /Claude Code/ }),
  ).toBeAttached()
})

test('retains routing drafts and reports failed saves', async ({ page }) => {
  await page.goto('/')
  const title = `Routing save failure ${Date.now()}`
  const card = await backlog(page, title)
  await page.route('**/api/v1/tasks/*/', (route) =>
    route.request().method() === 'PATCH'
      ? route.fulfill({ status: 500, json: { detail: 'Routing save failed' } })
      : route.continue(),
  )
  await card.getByRole('link', { name: `Open ${title}`, exact: true }).click()
  await page.getByRole('button', { name: 'Edit task', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Edit task', exact: true })
  await editor
    .getByLabel('Approach', { exact: true })
    .selectOption('local_only')
  await editor.getByRole('button', { name: 'Save changes' }).click()
  await expect(editor.getByRole('alert')).toContainText('Routing save failed')
  await expect(editor.getByLabel('Approach', { exact: true })).toHaveValue(
    'local_only',
  )
  await page.unroute('**/api/v1/tasks/*/')
  await editor.getByRole('button', { name: 'Save changes' }).click()
  await expect(editor).toHaveCount(0)
})

test('chooses a Git project in the shared editor and updates the scoped board', async ({
  page,
}) => {
  await page.goto('/')
  const title = `Choose a task project ${Date.now()}`
  await page.getByRole('button', { name: 'New Task', exact: true }).click()
  const composer = page.getByRole('dialog', { name: 'New task', exact: true })
  await composer.getByLabel('Title', { exact: false }).fill(title)
  await composer.getByRole('button', { name: 'Add to backlog' }).click()
  const card = page.getByRole('article', {
    name: title,
    exact: true,
    includeHidden: true,
  })
  await card.getByRole('link', { name: `Open ${title}`, exact: true }).click()
  await expect(
    page.getByRole('button', { name: 'Start planning', exact: true }),
  ).toBeDisabled()
  await page.getByRole('button', { name: 'Edit task', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Edit task', exact: true })
  const project = editor.getByRole('button', { name: /^Project optional/ })
  await project.click()
  await editor
    .getByRole('button', { name: 'Select Browser fixture repository' })
    .click()
  await editor.getByLabel('Base branch').selectOption('browser-base')
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === 'PATCH' &&
      response.url().includes('/api/v1/tasks/'),
  )
  const save = editor.getByRole('button', { name: 'Save changes' })
  await save.click()
  const { project: savedProject } = await (await saved).json()
  await expect(editor).toHaveCount(0)
  await expect(
    page.getByRole('button', { name: 'Start planning', exact: true }),
  ).toBeEnabled()
  await page.getByRole('button', { name: 'Back to Board' }).click()
  await expect(card).toContainText('Browser fixture repository')
  await page.goto(`/?project=${savedProject.id}`)
  await card.getByRole('link', { name: `Open ${title}`, exact: true }).click()
  await page.getByRole('button', { name: 'Edit task', exact: true }).click()
  await expect(editor.getByLabel('Base branch')).toHaveValue('browser-base')
  await project.click()
  await editor.getByRole('button', { name: /^No project/ }).click()
  await save.click()
  await expect(editor).toHaveCount(0)
  await page.getByRole('button', { name: 'Back to Board' }).click()
  await expect(card).toHaveCount(0)
  await page.goto('/')
  await expect(card).toContainText('No project')
})

test('keeps unsaved edits visible when the Backlog task changes elsewhere', async ({
  page,
}) => {
  await page.goto('/')
  const title = `Concurrent edit ${Date.now()}`
  const card = await backlog(page, title)
  const trigger = card.getByRole('link', {
    name: `Open ${title}`,
    exact: true,
  })
  const id = await trigger.getAttribute('data-task-id')
  const endpoint = `/api/v1/tasks/${id}/`
  const { csrfToken } = await (await page.request.get('/api/v1/csrf/')).json()
  const { revision } = await (await page.request.get(endpoint)).json()
  await trigger.click()
  await page.getByRole('button', { name: 'Edit task', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Edit task', exact: true })
  await editor.getByLabel('Description').fill('My unsaved edit')
  const concurrent = await page.request.patch(endpoint, {
    headers: { 'X-CSRFToken': csrfToken },
    data: { revision, description: 'Saved elsewhere' },
  })
  expect(concurrent.ok()).toBe(true)
  const save = editor.getByRole('button', { name: 'Save changes' })
  await save.click()
  await expect(editor.getByRole('alert')).toContainText('The task changed.')
  await expect(editor.getByLabel('Description')).toHaveValue('My unsaved edit')
  await expect(save).toBeDisabled()
  await editor.getByRole('button', { name: 'Discard edits and reload' }).click()
  await expect(editor.getByLabel('Description')).toHaveValue('Saved elsewhere')
  await editor.getByLabel('Description').fill('Reviewed and updated')
  await save.click()
  await expect(editor).toHaveCount(0)
  expect(await (await page.request.get(endpoint)).json()).toMatchObject({
    description: 'Reviewed and updated',
  })
})

for (const { mode, agent } of [
  { mode: 'frontier', agent: 'codex' },
  { mode: 'frontier', agent: 'claude' },
  { mode: 'local_only', agent: 'pi' },
]) {
  test(`runs ${mode} with ${agent} through Code Review and final approval`, async ({
    page,
  }) => {
    await page.goto('/')
    const title = `${mode} ${agent} workflow ${Date.now()}`
    const card = await backlog(page, title, mode, agent)
    const review = await start(page, card, title)
    const stages = ['Plan', 'Integrate', 'Code_Review']
    const buttons = [
      'Approve plan & start Integrate',
      'Approve & start review',
      'Approve code review & continue',
    ]
    for (let index = 0; index < stages.length; index++) {
      await expect(
        review
          .locator('.planning-conversation')
          .getByText(`${stages[index]} completed by ${agent}`, {
            exact: true,
          }),
      ).toBeAttached({ timeout: 20000 })
      await advance(review, buttons[index])
    }
    await expect(
      review.getByRole('button', { name: 'Give final approval', exact: true }),
    ).toBeEnabled({ timeout: 20000 })
    await review.getByRole('tab', { name: 'Conversation', exact: true }).click()
    await expect(
      review.getByRole('region', { name: 'Final approval brief' }),
    ).toBeVisible()
    await expect(
      review.getByRole('region', { name: 'Implementation validation' }),
    ).toContainText('python -m pytest')
    await advance(review, 'Give final approval')
    await expect(
      review.locator('.planning-conversation').getByText(/^Approved/),
    ).toBeAttached()
    const runRetro = agent === 'claude'
    if (runRetro) {
      const tasks = await page.request
        .get('/api/v1/tasks/')
        .then((response) => response.json())
      const task = tasks.find((item: { title: string }) => item.title === title)
      const before = await page.request
        .get(`/api/v1/tasks/${task.id}/workspace/`)
        .then((response) => response.json())
      await review
        .getByRole('button', { name: 'Run retrospective', exact: true })
        .click()
      await expect(
        review
          .locator('.planning-conversation')
          .getByText('Retro completed by claude', { exact: true }),
      ).toBeAttached({ timeout: 20000 })
      await review
        .getByRole('tab', { name: 'Conversation', exact: true })
        .click()
      await expect(
        review
          .locator('.planning-conversation')
          .getByText(
            'Suggested follow-up: add an automated regression check.',
            { exact: true },
          ),
      ).toBeVisible()
      await expect(
        review.locator('.planning-conversation').getByText(/^Approved/),
      ).toBeAttached()
      await expect(
        review.getByRole('button', { name: 'Give final approval' }),
      ).toHaveCount(0)
      const after = await page.request
        .get(`/api/v1/tasks/${task.id}/workspace/`)
        .then((response) => response.json())
      expect(after.fingerprint).toBe(before.fingerprint)
    }
    await review.getByRole('button', { name: 'Back to Board' }).click()
    await page.reload()
    await expect(card).toContainText('Approved')
    await card.getByRole('link', { name: `Open ${title}` }).click()
    await review.getByRole('tab', { name: 'Conversation', exact: true }).click()
    await expect(review.locator('.workflow-run')).toHaveCount(runRetro ? 4 : 3)
    await expect(review.getByRole('textbox')).toHaveCount(runRetro ? 1 : 0)
  })
}

test('refines a Backlog task through questions and carries the answers into Plan', async ({
  page,
}) => {
  await page.goto('/')
  const title = `[refine] Add task priorities ${Date.now()}`
  const card = await backlog(page, title, 'frontier', 'codex')
  await card.getByRole('link', { name: `Open ${title}` }).click()
  await page.getByRole('button', { name: 'Refine task', exact: true }).click()
  const review = page.getByRole('region', { name: title, exact: true })
  await expect(
    review.getByRole('heading', { name: 'Clarify task scope', exact: true }),
  ).toBeVisible({ timeout: 20000 })
  await review.getByRole('button', { name: 'Back to Board' }).click()
  await expect(
    page
      .getByRole('region', { name: 'Needs you', exact: true })
      .getByRole('article', { name: title, exact: true }),
  ).toBeVisible()
  await expect(card.getByLabel('Approach', { exact: true })).toHaveCount(0)
  await expect(card.getByRole('button', { name: /^Delete / })).toHaveCount(0)
  await card.getByRole('link', { name: `Open ${title}` }).click()
  await review
    .getByLabel('Answer and instructions')
    .fill('Display only; do not change sorting.')
  await review
    .getByRole('button', { name: 'Send answer & resume', exact: true })
    .click()
  await expect(
    review
      .locator('.planning-conversation')
      .getByText('Refine completed by codex', { exact: true }),
  ).toBeVisible({ timeout: 20000 })
  await advance(review, 'Start planning')
  await expect(
    review
      .locator('.planning-conversation')
      .getByText('Plan completed by codex', { exact: true }),
  ).toBeVisible({ timeout: 20000 })
  const tasks = await page.request
    .get('/api/v1/tasks/')
    .then((response) => response.json())
  const task = tasks.find((item: { title: string }) => item.title === title)
  const history = await page.request
    .get(`/api/v1/tasks/${task.id}/runs/`)
    .then((response) => response.json())
  expect(
    history.runs[0].input_context.artifacts.refinement.result.details,
  ).toContain('Display only')
  expect(history.runs).toHaveLength(3)
})

test('requires one routing choice before continuing an existing started task', async ({
  page,
}) => {
  await page.goto('/')
  const card = page.getByRole('article', {
    name: 'Existing task needs routing',
    exact: true,
  })
  await expect(card.getByLabel('Approach')).toHaveCount(0)
  await card
    .getByRole('link', { name: 'Open Existing task needs routing' })
    .click()
  const review = page.getByRole('region', {
    name: 'Existing task needs routing',
    exact: true,
  })
  await expect(review).toContainText('Choose routing before continuing')
  await expect(review.getByLabel('Approach').locator('option')).toHaveText([
    'Frontier',
    'Local Only',
  ])
  await review
    .getByLabel('Approach', { exact: true })
    .selectOption('local_only')
  await expect(review.getByLabel('Approach', { exact: true })).toHaveValue(
    'local_only',
  )
  await review.getByRole('button', { name: 'Save routing' }).click()
  await expect(review.getByLabel('Approach')).toHaveCount(0)
  await review.getByRole('radio', { name: 'Run checks again' }).check()
  await advance(review, 'Rerun checks')
  await expect(
    review
      .locator('.planning-conversation')
      .getByText('Plan completed by pi', { exact: true }),
  ).toBeVisible({ timeout: 20000 })
  await expect(review.getByLabel('Run history')).toHaveCount(0)
  await expect(
    review.getByRole('list', { name: 'Planning conversation' }),
  ).toContainText('Reply interrupted.')
})

for (const failure of ['validation', 'review']) {
  test(`leaves failed ${failure} for human-directed rework`, async ({
    page,
  }) => {
    await page.goto('/')
    const title = `[${failure} fails] Rework ${Date.now()}`
    const card = await backlog(page, title)
    const review = await start(page, card, title)
    await advance(review, 'Approve plan & start Integrate')
    if (failure === 'review') await advance(review, 'Approve & start review')
    const rail = review.getByRole('complementary', {
      name: 'Task details and actions',
    })
    await expect(
      rail.getByRole('heading', { name: 'Recover this run' }),
    ).toBeVisible({ timeout: 20000 })
    if (failure === 'review')
      await rail
        .getByRole('button', { name: 'Return to Integrate', exact: true })
        .click()
    await rail
      .getByRole('textbox', { name: /Instructions for/ })
      .fill('Fix the reported regression.')
    await rail.getByRole('button', { name: /^Send instructions &/ }).click()
    await expect(
      review
        .locator('[data-current-run="true"]')
        .getByText('Integrate completed by codex', { exact: true }),
    ).toBeAttached({ timeout: 20000 })
    if (failure === 'review') {
      await advance(review, 'Approve & start review')
      await advance(review, 'Approve code review & continue')
      await advance(review, 'Give final approval')
      await expect(
        review.locator('.planning-conversation').getByText(/^Approved/),
      ).toBeAttached()
      await expect(review.locator('.workflow-run')).toHaveCount(5)
    }
  })
}

test('cancels a running process and preserves its history', async ({
  page,
}) => {
  await page.goto('/')
  const title = `[cancel] Long task ${Date.now()}`
  const review = await start(page, await backlog(page, title), title)
  await expect(
    review.getByRole('tab', { name: 'Activity', exact: true }),
  ).toHaveAttribute('aria-selected', 'true')
  await expect(review.locator('.running-label')).toContainText('Running', {
    timeout: 20000,
  })
  await review.getByRole('button', { name: 'Stop run', exact: true }).click()
  await expect(
    review.getByRole('tab', { name: 'Checks', exact: true }),
  ).toHaveAttribute('aria-selected', 'true', { timeout: 20000 })
  await review.getByRole('tab', { name: 'Conversation', exact: true }).click()
  await expect(
    review.getByText('Reply stopped.', { exact: true }),
  ).toBeVisible()
  await review.getByRole('radio', { name: 'Run checks again' }).check()
  await expect(
    review.getByRole('button', { name: 'Rerun checks' }),
  ).toBeEnabled()
})

test('prevents approval after the reviewed code changes', async ({ page }) => {
  await page.goto('/')
  const title = `Stale review ${Date.now()}`
  const review = await start(page, await backlog(page, title), title)
  const approve = review.getByRole('button', {
    name: 'Approve plan & start Integrate',
  })
  await expect(approve).toBeEnabled({ timeout: 20000 })
  const tasks = await page.request
    .get('/api/v1/tasks/')
    .then((response) => response.json())
  const task = tasks.find((item: { title: string }) => item.title === title)
  await writeFile(
    path.join(task.workspace_path, 'README.md'),
    'Changed after review\n',
  )
  await expect(approve).toBeDisabled({ timeout: 10000 })
  await expect(
    review.getByText(
      'Workspace changes have made this result stale. Request a new reply before approving.',
    ),
  ).toBeVisible()
})

test('revises working stages in the conversation and requests changes from final approval', async ({
  page,
}) => {
  test.setTimeout(120000)
  await page.goto('/')
  const title = `Conversation through review ${Date.now()}`
  const card = await backlog(page, title)
  const review = await start(page, card, title)
  await advance(review, 'Approve plan & start Integrate')
  const stages = [
    {
      id: 'integrate',
      summary: 'Integrate completed by codex',
      approve: 'Approve & start review',
    },
    {
      id: 'code_review',
      summary: 'Code_Review completed by codex',
      approve: 'Approve code review & continue',
    },
  ]
  let count = 2
  for (const stage of stages) {
    await expect(review.locator('[data-current-run="true"]')).toContainText(
      stage.summary,
      { timeout: 20000 },
    )
    await expect(
      review.getByRole('button', { name: stage.approve }),
    ).toBeEnabled({ timeout: 20000 })
    await review.getByRole('tab', { name: 'Conversation', exact: true }).click()
    const input = review.getByLabel('Revision or rework instructions')
    const message = `Refine the ${stage.id} result using the agreed criteria.`
    if (stage.id === 'integrate') {
      await page.route('**/api/v1/tasks/*/actions/', (route) =>
        route.fulfill({
          status: 500,
          json: { detail: 'Could not submit revision' },
        }),
      )
      await input.fill(message)
      await review
        .getByRole('button', { name: 'Request revision', exact: true })
        .click()
      await expect(review.getByRole('alert')).toContainText(
        'Could not submit revision',
      )
      await expect(input).toHaveValue(message)
      await expect(review.locator('.workflow-run')).toHaveCount(count)
      await page.unroute('**/api/v1/tasks/*/actions/')
    }
    await input.fill(message)
    await expect(
      review.getByRole('button', { name: 'Request revision', exact: true }),
    ).toBeEnabled()
    await input.press('Enter')
    await expect(input).toHaveValue('')
    count++
    await expect(review.locator('.workflow-run')).toHaveCount(count, {
      timeout: 20000,
    })
    await expect(review.locator('[data-current-run="true"]')).toContainText(
      stage.summary,
    )
    await expect(
      review.getByRole('list', { name: 'Task conversation' }),
    ).toContainText(message)
    await review.getByRole('button', { name: 'Back to Board' }).click()
    await expect(
      page
        .locator('.workflow-column[data-stage="needs_you"]')
        .getByRole('article', { name: title, exact: true }),
    ).toBeVisible()
    await card.getByRole('link', { name: `Open ${title}`, exact: true }).click()
    await advance(review, stage.approve)
    if (stage.id !== 'code_review') count++
  }
  await expect(
    review.getByRole('button', { name: 'Give final approval' }),
  ).toBeEnabled()
  await review.getByRole('tab', { name: 'Conversation', exact: true }).click()
  await review
    .getByLabel('Revision or rework instructions')
    .fill('Make the final correction before approval.')
  await review
    .getByRole('button', { name: 'Send back to Integrate', exact: true })
    .click()
  await expect(review.locator('.workflow-run')).toHaveCount(6, {
    timeout: 20000,
  })
  await expect(review.locator('[data-current-run="true"]')).toContainText(
    'Integrate completed by codex',
  )
  await expect(
    review.getByRole('list', { name: 'Task conversation' }),
  ).toContainText('Make the final correction before approval.')
  await review.getByRole('button', { name: 'Back to Board' }).click()
  await page.reload()
  await card.getByRole('link', { name: `Open ${title}`, exact: true }).click()
  await expect(review.locator('.workflow-run')).toHaveCount(6)
  await review.getByRole('tab', { name: 'Conversation', exact: true }).click()
  await expect(
    review.getByRole('list', { name: 'Task conversation' }),
  ).toContainText('Refine the integrate result using the agreed criteria.')
})

test('returns to Plan from the Integrate composer with the full conversation preserved', async ({
  page,
}) => {
  await page.goto('/')
  const title = `Replan from conversation ${Date.now()}`
  const review = await start(page, await backlog(page, title), title)
  await advance(review, 'Approve plan & start Integrate')
  await expect(review.locator('[data-current-run="true"]')).toContainText(
    'Integrate completed by codex',
    { timeout: 20000 },
  )
  await expect(review.getByRole('tab', { name: 'Changes' })).toHaveAttribute(
    'aria-selected',
    'true',
    { timeout: 20000 },
  )
  await review.getByRole('tab', { name: 'Conversation', exact: true }).click()
  await review.getByLabel('Message action').selectOption('send_back')
  await review
    .getByLabel('Revision or rework instructions')
    .fill('Revisit the plan before making these changes.')
  await review
    .getByRole('button', { name: 'Send back to Plan', exact: true })
    .click()
  await expect(review.locator('.workflow-run')).toHaveCount(3, {
    timeout: 20000,
  })
  await expect(review.locator('[data-current-run="true"]')).toContainText(
    'Plan completed by codex',
  )
  await expect(
    review.getByRole('list', { name: 'Planning conversation' }),
  ).toContainText('Revisit the plan before making these changes.')
  await expect(review.getByLabel('Message your planning agent')).toBeVisible()
  await expect(review.locator('.workspace-path')).toHaveCount(0)
  await advance(review, 'Approve plan & start Integrate')
  await expect(review.locator('.workflow-run')).toHaveCount(4, {
    timeout: 20000,
  })
})

for (const width of [1280, 390]) {
  test(`refines a saved planning conversation before approval at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/')
    const title = `[conversation] Folder search ${width} ${Date.now()}`
    const card = await backlog(page, title)
    let review = await start(page, card, title)
    const thread = () =>
      review.getByRole('list', { name: 'Planning conversation' })
    const message = () => review.getByLabel('Message your planning agent')
    await expect(review.getByRole('tab', { name: 'Question' })).toHaveAttribute(
      'aria-selected',
      'true',
      { timeout: 20000 },
    )
    await review.getByRole('tab', { name: 'Conversation', exact: true }).click()
    await expect(thread()).toContainText(
      'What should happen when no matching files are found?',
      { timeout: 20000 },
    )
    await expect(review.getByLabel('Run history')).toHaveCount(0)
    await expect(review.locator('.workspace-path')).toHaveCount(0)
    await expect(review.locator('.test-report')).toHaveCount(0)
    await expect(
      review.getByRole('button', { name: 'Approve plan & start Integrate' }),
    ).toHaveCount(0)
    await expect(
      review.getByRole('button', { name: 'Send message' }),
    ).toBeDisabled()

    // Failed writes preserve the draft and never add phantom conversation turns.
    await page.route('**/api/v1/tasks/*/actions/', (route) =>
      route.fulfill({
        status: 500,
        json: { detail: 'Could not send message' },
      }),
    )
    await message().fill('Show an empty state.')
    await message().press('Shift+Enter')
    await message().press('End')
    await message().type('Keep the search field.')
    const firstMessage = await message().inputValue()
    await expect(message()).toHaveValue(
      'Show an empty state.\nKeep the search field.',
    )
    await review.getByRole('button', { name: 'Send message' }).click()
    await expect(review.getByRole('alert')).toContainText(
      'Could not send message',
    )
    await expect(message()).toHaveValue(firstMessage)
    await expect(thread().locator('.planning-message-user')).toHaveCount(1)
    await page.unroute('**/api/v1/tasks/*/actions/')
    await message().press('Enter')
    await expect(message()).toHaveValue('')
    const openDecision = async () => {
      if (width === 390)
        await review
          .getByRole('button', { name: /^Review decision/ })
          .click({ timeout: 20000 })
      await expect(
        page.getByRole('button', { name: 'Approve plan & start Integrate' }),
      ).toBeEnabled({ timeout: 20000 })
    }
    await openDecision()
    if (width === 390)
      await page.getByRole('button', { name: 'Close decision' }).click()
    await expect(thread().locator('.planning-message-user')).toHaveCount(2)
    await expect(
      thread().locator('.planning-message-agent').last(),
    ).toContainText(firstMessage)
    await review.getByRole('button', { name: 'Back to Board' }).click()
    await expect(
      page.locator('.workflow-column[data-stage="needs_you"]'),
    ).toContainText(title)

    await page.reload()
    // The title opens the conversation directly while the card remains collapsed.
    await card.getByRole('link', { name: `Open ${title}`, exact: true }).click()
    review = page.getByRole('region', { name: title, exact: true })
    await expect(thread().locator('.planning-message-user')).toHaveCount(2)
    await expect(thread()).toContainText(firstMessage)
    await message().fill('Also offer a clear filter button.')
    await expect(
      review.getByRole('button', { name: 'Send message' }),
    ).toBeEnabled()
    await message().press('Enter')
    await expect(review.locator('.workflow-run')).toHaveCount(3, {
      timeout: 20000,
    })
    await openDecision()
    if (width === 390)
      await page.getByRole('button', { name: 'Close decision' }).click()
    await expect(thread().locator('.planning-message-user')).toHaveCount(3)
    await expect(thread().locator('.planning-message-agent')).toHaveCount(3)
    await expect(
      thread().locator('.planning-message-agent').last(),
    ).toContainText('clear filter button')
    const overflow = await review.evaluate(
      (element) => element.scrollWidth > element.clientWidth,
    )
    expect(overflow).toBe(false)
    await openDecision()
    await page
      .getByRole('button', { name: 'Approve plan & start Integrate' })
      .click()
    await expect(review.getByRole('tab', { name: 'Changes' })).toHaveAttribute(
      'aria-selected',
      'true',
      { timeout: 20000 },
    )
    await review.getByRole('tab', { name: 'Conversation', exact: true }).click()
    await expect(
      review
        .locator('.planning-conversation')
        .getByText('Integrate completed by codex', { exact: true }),
    ).toBeVisible({ timeout: 20000 })
    // The conversation continues into Integrate with every planning turn intact.
    await expect(review.locator('.workflow-run')).toHaveCount(4)
    await expect(review.getByLabel('Run history')).toHaveCount(0)
    await expect(
      review.getByRole('list', { name: 'Task conversation' }),
    ).toContainText(firstMessage)
    const tasks = await page.request.get('/api/v1/tasks/').then((r) => r.json())
    const task = tasks.find((item: { title: string }) => item.title === title)
    const history = await page.request
      .get(`/api/v1/tasks/${task.id}/runs/`)
      .then((r) => r.json())
    expect(
      history.runs[0].input_context.artifacts.approved_plan.result.details,
    ).toContain('clear filter button')
  })
}
