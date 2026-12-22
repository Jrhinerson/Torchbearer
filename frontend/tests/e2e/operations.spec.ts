import { expect, test } from '@playwright/test'
import type { Task } from '../../src/features/tasks/api'

test('shows live CLI activity and keeps it available after cancellation', async ({
  page,
}) => {
  await page.goto('/')
  const { csrfToken } = await (await page.request.get('/api/v1/csrf/')).json()
  const [repository] = await (
    await page.request.get('/api/v1/repositories/')
  ).json()
  const headers = { 'X-CSRFToken': csrfToken }
  const title = '[activity] Check live progress'
  const task: Task = await (
    await page.request.post('/api/v1/tasks/', {
      headers,
      data: { title, repository: repository.id },
    })
  ).json()
  const started = await page.request.post(`/api/v1/tasks/${task.id}/actions/`, {
    headers,
    data: { action: 'start', revision: task.revision },
  })
  expect(started.ok()).toBe(true)
  await page.getByRole('link', { name: `Open ${title}`, exact: true }).click()
  const workspace = page.getByRole('region', { name: title, exact: true })
  await expect(
    workspace.getByRole('button', { name: 'Workflow stages' }),
  ).toHaveAttribute('aria-expanded', 'true')
  const active = workspace.getByRole('tabpanel', {
    name: 'Activity',
    exact: true,
  })
  await expect(
    active.getByText('python -m pytest -q', { exact: true }),
  ).toBeVisible({
    timeout: 20000,
  })
  await expect(workspace.locator('.running-label')).toContainText('Running')
  await workspace
    .getByRole('tab', { name: 'Conversation', exact: true })
    .click()
  await expect(
    workspace.getByRole('button', { name: /^Plan:/ }),
  ).toHaveAttribute('aria-current', 'step')
  await expect(
    workspace.getByRole('button', { name: /^Model and thinking:/ }),
  ).toBeDisabled()
  const settings = workspace.getByRole('dialog', {
    name: 'Agent chat settings',
  })
  await expect(settings).toBeHidden()
  await page.setViewportSize({ width: 320, height: 800 })
  await workspace.getByRole('tab', { name: 'Activity', exact: true }).click()
  await expect(active.getByText('Bash', { exact: true })).toBeVisible()
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(320)
  await workspace.getByRole('button', { name: 'Stop run' }).click()
  await expect(
    workspace.getByRole('tab', { name: 'Checks', exact: true }),
  ).toHaveAttribute('aria-selected', 'true')
  await workspace
    .getByRole('tab', { name: 'Conversation', exact: true })
    .click()
  await expect(
    workspace.getByText('Reply stopped.', { exact: true }),
  ).toBeVisible()
  await expect(active).toBeHidden()
  await expect(
    workspace.getByRole('button', { name: /^Model and thinking:/ }),
  ).toBeEnabled()
  await workspace.getByRole('button', { name: /^Model and thinking:/ }).click()
  await expect(settings.getByLabel('Sandbox', { exact: true })).toBeEnabled()
  await page.keyboard.press('Escape')
  await workspace.getByRole('tab', { name: 'Activity', exact: true }).click()
  await expect(
    active.getByText('python -m pytest -q', { exact: true }),
  ).toBeVisible()
  await workspace
    .getByRole('tab', { name: 'Conversation', exact: true })
    .click()
  const diagnostics = workspace.getByText('Reply diagnostics', { exact: true })
  await expect(diagnostics.locator('..')).toHaveJSProperty('open', false)
  await diagnostics.click()
  await expect(workspace.locator('.run-log')).toContainText('cmd-silent')
  await page.setViewportSize({ width: 1280, height: 850 })
  await workspace
    .getByLabel('Message your planning agent')
    .fill('Continue after stopping.')
  await workspace.getByRole('button', { name: 'Send message' }).click()
  await expect(
    workspace.getByRole('button', { name: 'Approve plan & start Integrate' }),
  ).toBeEnabled({ timeout: 20000 })
})

for (const frontier of ['claude', 'codex'] as const) {
  test(`shows reported and missing usage with ${frontier} and Pi`, async ({
    page,
  }) => {
    await page.goto('/')
    const { csrfToken } = await (await page.request.get('/api/v1/csrf/')).json()
    const [repository] = await (
      await page.request.get('/api/v1/repositories/')
    ).json()
    const headers = { 'X-CSRFToken': csrfToken }
    const title = `[usage] ${frontier} with Pi for integration`
    const created = await page.request.post('/api/v1/tasks/', {
      headers,
      data: {
        title,
        repository: repository.id,
        routing_mode: 'frontier',
        frontier_agent: frontier,
      },
    })
    expect(created.ok()).toBe(true)
    const draft: Task = await created.json()
    const configured = await page.request.patch(`/api/v1/tasks/${draft.id}/`, {
      headers,
      data: {
        revision: draft.revision,
        chat_stage: 'integrate',
        chat_settings: { agent: 'pi' },
      },
    })
    expect(configured.ok()).toBe(true)
    const task: Task = await configured.json()
    const started = await page.request.post(
      `/api/v1/tasks/${task.id}/actions/`,
      {
        headers,
        data: { action: 'start', revision: task.revision },
      },
    )
    expect(started.ok()).toBe(true)
    await page.getByRole('link', { name: `Open ${title}`, exact: true }).click()
    const workspace = page.getByRole('region', { name: title, exact: true })
    const forStage = (stage: string) =>
      workspace
        .locator(`.workflow-run[data-stage="${stage}"]`)
        .getByRole('group', { name: 'Run usage' })
    const plan = forStage('plan')
    await expect(plan).toContainText('150 input tokens', { timeout: 20000 })
    await expect(
      workspace.locator('.workflow-run[data-stage="plan"] .workflow-run-meta'),
    ).toContainText('Provider default')
    await expect(
      workspace.locator('.workflow-run[data-stage="plan"] .workflow-run-meta'),
    ).toContainText('read-only')
    const reportedCost = frontier === 'claude'
    await expect(plan).toContainText(
      reportedCost ? 'Estimated cost $0.00' : 'Cost unavailable',
    )
    await workspace.getByRole('tab', { name: 'History', exact: true }).click()
    const summary = workspace.getByRole('group', {
      name: 'Task usage and cost',
    })
    await expect(summary).toHaveJSProperty('open', false)
    await expect(
      summary.getByText('Estimated cost', { exact: true }),
    ).toBeHidden()
    await summary.getByText('Usage & cost', { exact: true }).press('Enter')
    await expect(summary).toHaveJSProperty('open', true)
    const value = (label: string) =>
      summary.getByText(label, { exact: true }).locator('..').locator('dd')
    await expect(value('Estimated cost')).toHaveText(
      reportedCost ? '$0.00' : 'Unavailable',
    )
    await expect(value('Run time')).toHaveText(/\d/)

    await workspace
      .getByRole('button', { name: 'Approve plan & start Integrate' })
      .click()
    await expect(
      workspace.getByRole('tab', { name: 'Changes' }),
    ).toHaveAttribute('aria-selected', 'true', { timeout: 20000 })
    await workspace.getByRole('tab', { name: 'Conversation' }).click()
    const integrate = forStage('integrate')
    await expect(integrate).toContainText('90 input tokens', { timeout: 20000 })
    await expect(integrate).toContainText('10 output tokens')
    await expect(integrate).toContainText('Cost unavailable')
    await workspace.getByRole('tab', { name: 'History', exact: true }).click()
    await summary.getByText('Usage & cost', { exact: true }).press('Enter')
    await expect(value('Input tokens')).toHaveText('240')
    await expect(value('Cache read tokens')).toHaveText('60')
    await expect(value('Estimated cost')).toHaveText(
      reportedCost ? '$0.00 (partial)' : 'Unavailable',
    )
  })
}

test('uses a selected discovery workflow through decision acceptance', async ({
  page,
}, testInfo) => {
  test.setTimeout(90000)
  await page.goto('/')
  await page.getByRole('button', { name: 'New Task', exact: true }).click()
  const composer = page.getByRole('dialog', { name: 'New task', exact: true })
  const title = 'Compare queue backends'
  await composer.getByLabel('Title', { exact: false }).fill(title)
  await composer
    .getByLabel('Work type', { exact: true })
    .selectOption('research')
  await expect(composer).toContainText('Discovery and design review')
  await composer.getByRole('button', { name: /^Project optional/ }).click()
  await composer
    .getByRole('button', {
      name: 'Select Browser fixture repository',
      exact: true,
    })
    .click()
  await composer.getByRole('button', { name: 'Add to backlog' }).click()
  const card = page.getByRole('article', { name: title, exact: true })
  await card.getByRole('link', { name: `Open ${title}`, exact: true }).click()
  const workspace = page.getByRole('region', { name: title, exact: true })
  await expect(workspace).toContainText('Discovery and design review')
  await workspace
    .getByRole('button', { name: 'Start planning', exact: true })
    .click()
  const approve = (name: string) =>
    workspace.getByRole('button', { name, exact: true })
  await expect(approve('Approve plan & start investigation')).toBeEnabled({
    timeout: 20000,
  })
  await expect(
    workspace.getByRole('button', { name: 'Workflow stages' }),
  ).toHaveAttribute('aria-expanded', 'true')
  const plan = workspace.getByRole('button', { name: /^Frame question:/ })
  const investigation = workspace.getByRole('button', {
    name: /^Investigate sources:/,
  })
  const approval = workspace.getByRole('button', {
    name: /^Approve investigation plan:/,
  })
  await expect(plan).toHaveAccessibleDescription('Responsible: Codex')
  const planEmblem = plan.locator('[data-agent="codex"]')
  // Workflow updates can move the stage under the pointer while it opens.
  await expect(async () => {
    await page.mouse.move(0, 0)
    await plan.hover({ timeout: 1000 })
    await expect(planEmblem).toBeVisible({ timeout: 1000 })
  }).toPass({ timeout: 5000 })
  await expect(investigation).toHaveAccessibleDescription('Responsible: Codex')
  const investigationEmblem = investigation.locator('[data-agent="codex"]')
  await investigation.focus()
  await expect(investigationEmblem).toBeVisible()
  await expect(approval).toHaveAccessibleDescription('Responsible: You')
  await expect(approval).toHaveAttribute('aria-current', 'step')
  await expect(approval.locator('.flow-node-owner')).toHaveText('You')
  await approve('Approve plan & start investigation').click()
  await expect(approve('Approve findings & start decision review')).toBeEnabled(
    { timeout: 20000 },
  )
  const findings = workspace.getByRole('button', { name: /^Approve findings:/ })
  const stages = workspace.getByRole('button', { name: 'Workflow stages' })
  if ((await stages.getAttribute('aria-expanded')) === 'false')
    await stages.click()
  await plan.click({ timeout: 5000 })
  await expect(
    workspace.getByRole('heading', { name: 'Attempt 1 result' }),
  ).toBeVisible()
  await expect(findings).toHaveAttribute('aria-current', 'step')
  await workspace.getByRole('button', { name: /^Attempt 2/ }).click()
  await workspace
    .getByRole('tab', { name: 'Conversation', exact: true })
    .click()
  await expect(
    workspace.getByRole('region', { name: 'Decision findings' }),
  ).toContainText('Local queue')
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.screenshot({
    path: testInfo.outputPath('operations-discovery-desktop.png'),
    fullPage: true,
  })
  await page.setViewportSize({ width: 320, height: 800 })
  const flow = workspace.locator('.workspace-flow')
  if (await flow.evaluate((element: HTMLDetailsElement) => element.open))
    await workspace.getByRole('button', { name: 'Workflow stages' }).click()
  await expect(flow).toHaveJSProperty('open', false)
  await workspace.getByRole('button', { name: 'Workflow stages' }).click()
  await expect(investigationEmblem).toBeVisible()
  await workspace.getByRole('button', { name: 'Workflow stages' }).click()
  await workspace.getByRole('tab', { name: 'History', exact: true }).click()
  await expect(
    workspace.getByRole('group', { name: 'Task usage and cost' }),
  ).toHaveJSProperty('open', false)
  await workspace
    .getByRole('tab', { name: 'Conversation', exact: true })
    .click()
  await expect(
    workspace.getByRole('region', { name: 'Decision findings' }),
  ).toContainText('Local queue')
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true)
  await page.screenshot({
    path: testInfo.outputPath('operations-discovery-mobile.png'),
    fullPage: true,
  })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await approve('Approve findings & start decision review').click()
  await expect(approve('Approve decision review & continue')).toBeEnabled({
    timeout: 20000,
  })
  await approve('Approve decision review & continue').click()
  await expect(
    workspace.getByRole('button', { name: 'Workflow stages' }),
  ).toHaveAttribute('aria-expanded', 'true')
  await expect(approve('Accept decision')).toBeEnabled({ timeout: 20000 })
  await expect(
    workspace.getByRole('button', { name: /^Accept decision: waiting/i }),
  ).toHaveAttribute('aria-current', 'step')
  await approve('Accept decision').click()
  await expect(
    workspace.locator('.task-flow [aria-current="step"]'),
  ).toHaveCount(0)
  await workspace.getByRole('button', { name: 'Back to Board' }).click()
  await expect(
    page
      .getByRole('region', { name: 'Done', exact: true })
      .getByRole('article', { name: title }),
  ).toBeVisible()
})

test('preserves drafts across failed workspace refreshes', async ({ page }) => {
  await page.goto('/')
  const token = (await (await page.request.get('/api/v1/csrf/')).json())
    .csrfToken
  const repositories = await (
    await page.request.get('/api/v1/repositories/')
  ).json()
  const title = `Workspace refresh ${Date.now()}`
  const created = await (
    await page.request.post('/api/v1/tasks/', {
      headers: { 'X-CSRFToken': token },
      data: { title, repository: repositories[0].id },
    })
  ).json()
  await page.request.post(`/api/v1/tasks/${created.id}/actions/`, {
    headers: { 'X-CSRFToken': token },
    data: { action: 'start', revision: created.revision },
  })
  await page.getByRole('link', { name: `Open ${title}`, exact: true }).click()
  const workspace = page.getByRole('region', { name: title, exact: true })
  await expect(
    workspace.getByRole('button', {
      name: 'Approve plan & start Integrate',
      exact: true,
    }),
  ).toBeEnabled({ timeout: 20000 })
  await expect(
    workspace.getByRole('complementary', { name: 'Task details and actions' }),
  ).toContainText('Approval needed')
  await workspace
    .getByLabel('Message your planning agent')
    .fill('Keep this draft')
  const flowUrl = `**/api/v1/tasks/${created.id}/flow/`
  await page.route(flowUrl, (route) =>
    route.fulfill({ status: 500, json: { detail: 'Flow refresh failed' } }),
  )
  await expect(workspace.getByRole('alert')).toContainText(
    'Flow refresh failed',
  )
  await expect(
    workspace.getByRole('button', {
      name: 'Approve plan & start Integrate',
      exact: true,
    }),
  ).toBeDisabled()
  await expect(workspace.getByLabel('Message your planning agent')).toHaveValue(
    'Keep this draft',
  )
  await page.unroute(flowUrl)
  await workspace
    .getByRole('button', { name: 'Reload runs', exact: true })
    .click()
  await expect(
    workspace.getByRole('button', {
      name: 'Approve plan & start Integrate',
      exact: true,
    }),
  ).toBeEnabled()
  await expect(workspace.getByLabel('Message your planning agent')).toHaveValue(
    'Keep this draft',
  )
  await expect(
    workspace.getByRole('button', { name: 'Focus workspace' }),
  ).toHaveCount(0)
  await workspace.getByRole('button', { name: 'Back to Board' }).click()
  await expect(
    page.getByRole('link', { name: `Open ${title}`, exact: true }),
  ).toBeFocused()
})

test('ignores delayed flow responses after selecting another task', async ({
  page,
}) => {
  await page.goto('/')
  const tokenResponse = await page.request.get('/api/v1/csrf/')
  await expect(tokenResponse).toBeOK()
  const { csrfToken } = await tokenResponse.json()
  // The Windows CI proxy can briefly refuse a connection during board loading.
  let repositoryId: string | undefined
  await expect(async () => {
    const response = await page.request.get('/api/v1/repositories/')
    await expect(response).toBeOK()
    const [repository] = await response.json()
    repositoryId = repository?.id
    expect(repositoryId).toBeTruthy()
  }).toPass({ timeout: 5000 })
  const tasks: Task[] = []
  for (const name of ['Delayed selection', 'Current selection']) {
    const created = await page.request.post('/api/v1/tasks/', {
      headers: { 'X-CSRFToken': csrfToken },
      data: { title: `${name} ${Date.now()}`, repository: repositoryId },
    })
    await expect(created).toBeOK()
    const task = await created.json()
    const started = await page.request.post(
      `/api/v1/tasks/${task.id}/actions/`,
      {
        headers: { 'X-CSRFToken': csrfToken },
        data: { action: 'start', revision: task.revision },
      },
    )
    await expect(started).toBeOK()
    tasks.push(task)
  }
  let release!: () => void
  const barrier = new Promise<void>((resolve) => {
    release = resolve
  })
  let intercept = true
  await page.route(`**/api/v1/tasks/${tasks[0].id}/flow/`, async (route) => {
    if (!intercept) return route.continue()
    intercept = false
    const response = await route.fetch()
    await barrier
    await route.fulfill({ response }).catch(() => {})
  })
  const requested = page.waitForRequest((request) =>
    request.url().endsWith(`/tasks/${tasks[0].id}/flow/`),
  )
  await page
    .getByRole('link', { name: `Open ${tasks[0].title}`, exact: true })
    .click()
  await requested
  await page.getByRole('button', { name: 'Back to Board' }).click()
  await page
    .getByRole('link', { name: `Open ${tasks[1].title}`, exact: true })
    .click()
  release()
  const selected = page.getByRole('region', {
    name: tasks[1].title,
    exact: true,
  })
  await expect(
    selected.getByRole('button', {
      name: 'Approve plan & start Integrate',
      exact: true,
    }),
  ).toBeEnabled({ timeout: 20000 })
  await expect(
    page.getByRole('region', { name: tasks[0].title, exact: true }),
  ).toHaveCount(0)
  await expect(selected).not.toContainText(tasks[0].title)
})

test('shows the Operations board with a compact header and task actions', async ({
  page,
}) => {
  await page.goto('/')
  await expect(page).toHaveTitle('Operations | Torchbearer')
  const board = page.getByRole('region', { name: 'Operations columns' })
  await expect(board.getByRole('heading', { level: 2 })).toHaveText([
    'Backlog',
    'Active',
    'Needs you',
    'Done',
  ])
  await expect(
    page.getByRole('region', { name: 'Agent task activity' }),
  ).toHaveCount(0)
  await expect(page.getByText('Filter', { exact: true })).toHaveCount(0)
  await expect(page.getByLabel('Filter by project')).toHaveCount(0)
  await expect(
    page.getByText('Agent work, handoffs, and decisions.', { exact: true }),
  ).toHaveCount(0)
  const header = page.locator('.operations-heading')
  await expect(header.getByRole('tab')).toHaveCount(0)
  await expect(header.getByRole('button', { name: 'New Task' })).toBeVisible()
  await expect(header.getByRole('button', { name: 'GitHub' })).toBeVisible()
  const bounds = (await header.boundingBox())!
  expect(bounds.height).toBeLessThan(90)
  await page.setViewportSize({ width: 320, height: 800 })
  await expect(
    page.getByRole('heading', { name: 'Operations', exact: true }),
  ).toBeVisible()
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true)
})

test('retries a failed attempt from the shared composer and preserves the source error', async ({
  page,
}) => {
  await page.goto('/')
  const csrf = (await (await page.request.get('/api/v1/csrf/')).json())
    .csrfToken
  const repos = await (await page.request.get('/api/v1/repositories/')).json()
  const task = await (
    await page.request.post('/api/v1/tasks/', {
      headers: { 'X-CSRFToken': csrf },
      data: {
        title: `[validation fails] Inspector recovery ${Date.now()}`,
        repository: repos[0].id,
      },
    })
  ).json()
  await page.request.post(`/api/v1/tasks/${task.id}/actions/`, {
    headers: { 'X-CSRFToken': csrf },
    data: { action: 'start', revision: task.revision },
  })
  await page
    .getByRole('link', { name: `Open ${task.title}`, exact: true })
    .click()
  const workspace = page.getByRole('region', { name: task.title, exact: true })
  await workspace
    .getByRole('button', {
      name: 'Approve plan & start Integrate',
      exact: true,
    })
    .click({ timeout: 20000 })
  const inspector = workspace.getByRole('complementary', {
    name: 'Task details and actions',
  })
  await expect(inspector).toContainText('Recover this run', { timeout: 20000 })
  await expect(
    workspace.getByRole('tab', { name: 'Checks', exact: true }),
  ).toHaveAttribute('aria-selected', 'true')
  const before = await (
    await page.request.get(`/api/v1/tasks/${task.id}/runs/`)
  ).json()
  await inspector.getByRole('radio', { name: 'Run checks again' }).check()
  await inspector.getByRole('button', { name: 'Rerun checks' }).click()
  await expect
    .poll(
      async () =>
        (
          await (
            await page.request.get(`/api/v1/tasks/${task.id}/runs/`)
          ).json()
        ).runs.length,
    )
    .toBe(before.runs.length + 1)
  const after = await (
    await page.request.get(`/api/v1/tasks/${task.id}/runs/`)
  ).json()
  expect(
    after.runs.find((run: { id: string }) => run.id === before.runs[0].id)
      .state,
  ).toBe('failed')
})

test('revalidates unchanged flows and checks only workspace fingerprints', async ({
  page,
}) => {
  await page.goto('/')
  const csrf = (await (await page.request.get('/api/v1/csrf/')).json())
    .csrfToken
  const repos = await (await page.request.get('/api/v1/repositories/')).json()
  const task = await (
    await page.request.post('/api/v1/tasks/', {
      headers: { 'X-CSRFToken': csrf },
      data: {
        title: `Conditional detail ${Date.now()}`,
        repository: repos[0].id,
      },
    })
  ).json()
  await page.request.post(`/api/v1/tasks/${task.id}/actions/`, {
    headers: { 'X-CSRFToken': csrf },
    data: { action: 'start', revision: task.revision },
  })
  let previews = 0
  let fingerprints = 0
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (!url.pathname.endsWith(`/tasks/${task.id}/workspace/`)) return
    if (url.searchParams.get('fingerprint') === '1') fingerprints++
    else previews++
  })
  await page
    .getByRole('link', { name: `Open ${task.title}`, exact: true })
    .click()
  const workspace = page.getByRole('region', { name: task.title, exact: true })
  await expect(
    workspace.getByRole('button', {
      name: 'Approve plan & start Integrate',
      exact: true,
    }),
  ).toBeEnabled({ timeout: 20000 })
  await page.waitForResponse(
    (response) =>
      response.url().endsWith(`/tasks/${task.id}/flow/`) &&
      response.status() === 304,
  )
  await expect.poll(() => fingerprints).toBeGreaterThanOrEqual(2)
  expect(previews).toBe(0)
  await expect(workspace.getByRole('tab')).toHaveCount(5)
  await expect(
    workspace.getByText('Current workspace changes', { exact: true }),
  ).toHaveCount(0)
  await workspace.getByRole('tab', { name: 'Changes' }).click()
  await expect(
    workspace.getByText('Snapshot matches this attempt.'),
  ).toBeVisible()
  expect(previews).toBe(1)
  await workspace.getByRole('tab', { name: /Checks/ }).click()
  await expect(workspace.getByText('Reported checks')).toBeVisible()
})

for (const height of [850, 1100]) {
  test(`opens the workspace in the board's layout at ${height}px height`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height })
    await page.goto('/')
    const token = (await (await page.request.get('/api/v1/csrf/')).json())
      .csrfToken
    const repositories = await (
      await page.request.get('/api/v1/repositories/')
    ).json()
    const task = await (
      await page.request.post('/api/v1/tasks/', {
        headers: { 'X-CSRFToken': token },
        data: {
          title: `Task workspace ${height} ${Date.now()}`,
          repository: repositories[0].id,
        },
      })
    ).json()
    await page.request.post(`/api/v1/tasks/${task.id}/actions/`, {
      headers: { 'X-CSRFToken': token },
      data: { action: 'start', revision: task.revision },
    })
    const trigger = page.getByRole('link', {
      name: `Open ${task.title}`,
      exact: true,
    })
    await expect(trigger).toBeVisible()
    const main = await page.getByRole('main').elementHandle()
    const nav = page.getByRole('navigation', { name: 'Main navigation' })
    const operationsLink = nav.getByRole('link', { name: 'Operations' })
    const projects = page.getByRole('navigation', { name: 'Projects' })
    const toggleProjects = projects.getByRole('button', {
      name: 'Projects',
      exact: true,
    })
    const allProjects = projects.getByRole('link', { name: 'All projects' })
    await expect(toggleProjects).toHaveAttribute('aria-expanded', 'true')
    await expect(allProjects).toBeVisible()
    await toggleProjects.press('Enter')
    await expect(allProjects).toBeHidden()
    await toggleProjects.press('Enter')
    await expect(allProjects).toBeVisible()
    await expect(projects.getByRole('searchbox')).toHaveCount(0)
    await expect(
      projects.getByRole('link', { name: 'No project', exact: true }),
    ).toHaveCount(0)
    const board = page.getByRole('region', { name: 'Operations columns' })
    await expect(board).toBeVisible()
    const mainBounds = (await main!.boundingBox())!
    const footer = (await page.locator('.app-footer').boundingBox())!
    for (const column of await page
      .locator('.operations-board .workflow-column')
      .all()) {
      const bounds = (await column.boundingBox())!
      expect(footer.y - bounds.y - bounds.height).toBeLessThan(24)
      expect(bounds.height).toBeGreaterThan(height - 360)
    }
    await trigger.click()
    const workspaceUrl = `/tasks/${task.id}/workspace`
    const workspace = page.getByRole('region', {
      name: task.title,
      exact: true,
    })
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === workspaceUrl && ['', '?review=1'].includes(url.search),
    )
    const firstWorkspaceUrl = page.url()
    await expect(operationsLink).toHaveAttribute('aria-current', 'location')
    await expect(toggleProjects).toHaveAttribute('aria-expanded', 'true')
    await expect(allProjects).toBeVisible()
    await expect(
      page.getByRole('region', { name: 'Agent task activity' }),
    ).toHaveCount(0)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(workspace.getByRole('tab')).toHaveCount(5)
    await expect(
      workspace.getByRole('button', { name: 'Browser', exact: true }),
    ).toBeVisible()
    await expect(board).toHaveCount(0)
    expect(
      await workspace.evaluate(
        (element, slot) => element.closest('main') === slot,
        main,
      ),
    ).toBe(true)
    const graph = workspace.locator('.workspace-flow')
    await expect(graph.locator('[data-flow-id]').first()).toBeVisible()
    await expect(
      graph.locator('.flow-attempts, .decision-history, .workflow-hint'),
    ).toHaveCount(0)
    expect(
      await graph.evaluate(
        (element) => element.scrollHeight - element.clientHeight,
      ),
    ).toBeLessThanOrEqual(1)
    const workspaceBounds = (await workspace.boundingBox())!
    expect(workspaceBounds.x).toBe(mainBounds.x)
    expect(workspaceBounds.width).toBe(mainBounds.width)
    await workspace
      .getByRole('tab', { name: 'Conversation', exact: true })
      .click()
    const message = workspace.getByLabel('Message your planning agent')
    await message.fill('Keep this draft in the workspace.')
    const browser = workspace.getByRole('button', {
      name: 'Browser',
      exact: true,
    })
    await browser.click()
    await expect(browser).toHaveAttribute('aria-pressed', 'true')
    await browser.click()
    await expect(message).toHaveValue('Keep this draft in the workspace.')
    await expect(workspace.locator('.planning-composer')).toBeInViewport()
    await page.keyboard.press('Escape')
    await expect(workspace).toBeVisible()
    await page.reload()
    await expect(workspace).toBeVisible()
    await expect(page).toHaveURL(firstWorkspaceUrl)
    await expect(toggleProjects).toHaveAttribute('aria-expanded', 'true')
    await expect(operationsLink).toHaveAttribute('aria-current', 'location')
    await expect(
      page.getByRole('region', { name: 'Agent task activity' }),
    ).toHaveCount(0)
    await page.goBack()
    await expect(page).toHaveURL('/')
    await page.goForward()
    await expect(workspace).toBeVisible()
    await workspace.getByRole('button', { name: 'Back to Board' }).click()
    await expect(page).toHaveURL('/')
    await expect(operationsLink).toHaveAttribute('aria-current', 'page')
    await expect(trigger).toBeFocused()

    const project = task.project!.id
    const activityUrl = `/?project=${project}&view=activity`
    await page.goto(activityUrl)
    await expect(board).toBeVisible()
    await expect(
      page.getByRole('region', { name: 'Operations activity' }),
    ).toHaveCount(0)
    const reviewUrl = `${workspaceUrl}?project=${project}&review=1`
    await expect(trigger).toHaveAttribute('href', reviewUrl, { timeout: 20000 })
    await trigger.click()
    await expect(page).toHaveURL(reviewUrl)
    await expect(workspace).toBeVisible()
    const flow = await page.request.get(`/api/v1/tasks/${task.id}/flow/`)
    const { latest_run_id: runId } = await flow.json()
    expect(runId).toBeTruthy()
    await page.goto(`${workspaceUrl}?project=${project}&run=${runId}`)
    await expect(toggleProjects).toHaveAttribute('aria-expanded', 'true')
    await expect(
      projects.getByRole('link', { name: 'Browser fixture repository' }),
    ).toHaveAttribute('aria-current', 'page')
    await page.goBack()
    await expect(page).toHaveURL(`${workspaceUrl}?project=${project}&review=1`)
    await page.goForward()
    await workspace.getByRole('button', { name: 'Back to Board' }).click()
    await expect(page).toHaveURL(`/?project=${project}`)
    await expect(trigger).toBeFocused()
  })
}
