import { expect, test } from '@playwright/test'

const connected = {
  available: true,
  unavailable_reason: '',
  account: {
    id: 1,
    login: 'octo',
    name: 'Octo',
    connected_at: '2026-01-01T00:00:00Z',
    reauthorization_required: false,
  },
}

test.beforeEach(async ({ page }) => {
  await page.route('**/api/v1/connections/github/', (route) =>
    route.fulfill({ json: connected }),
  )
  await page.route('https://avatars.githubusercontent.com/**', (route) =>
    route.fulfill({
      contentType: 'image/png',
      body: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
        'base64',
      ),
    }),
  )
})

test('links the CLI account before the first import and reuses it when reopened', async ({
  page,
}) => {
  let linkRequests = 0
  await page.route('**/api/v1/connections/github/', (route) =>
    route.fulfill({
      json: linkRequests ? connected : { ...connected, account: null },
    }),
  )
  await page.route(
    '**/api/v1/connections/github/auto-connect/',
    async (route) => {
      expect(route.request().headers()['x-csrftoken']).toBeTruthy()
      linkRequests++
      await route.fulfill({ json: connected })
    },
  )
  await page.route('**/api/v1/connections/github/browse/', (route) =>
    route.fulfill(
      linkRequests
        ? { json: { items: [{ name: 'octo/project' }], has_next: false } }
        : { status: 409, json: { detail: 'Connect GitHub to continue.' } },
    ),
  )

  await page.goto('/')
  const pull = page.getByRole('button', { name: 'GitHub', exact: true })
  const picker = page.getByRole('dialog', { name: 'Pull from GitHub' })
  const repository = picker.getByRole('button', { name: 'octo/project' })
  await pull.click()
  await page.getByRole('button', { name: 'Import issues', exact: true }).click()
  await expect(repository).toBeVisible()
  await picker
    .getByRole('button', { name: 'Close GitHub issue picker' })
    .click()
  await pull.click()
  await page.getByRole('button', { name: 'Import issues', exact: true }).click()
  await expect(repository).toBeVisible()
  expect(linkRequests).toBe(1)
})

test('imports a GitHub issue into an editable task and keeps its source link', async ({
  page,
}) => {
  const body = (
    'Steps to reproduce.\n\n' + 'Retry the request.\n'.repeat(600)
  ).slice(0, 10000)
  await page.route('**/api/v1/connections/github/browse/', async (route) => {
    const request = route.request()
    expect(request.headers()['x-csrftoken']).toBeTruthy()
    const { repository, page: pageNumber } = request.postDataJSON()
    const items = repository
      ? pageNumber === 1
        ? []
        : [
            {
              repository,
              number: 42,
              title: 'Fix a timeout',
              body,
              assignees: [
                {
                  login: 'maya',
                  name: 'Maya Chen',
                  avatar_url: 'https://avatars.githubusercontent.com/u/1',
                },
              ],
            },
          ]
      : [{ name: 'octo/project' }]
    await route.fulfill({
      json: { items, has_next: repository && pageNumber === 1 ? true : false },
    })
  })

  await page.goto('/')
  const pull = page.getByRole('button', { name: 'GitHub', exact: true })
  await pull.click()
  await page.getByRole('button', { name: 'Import issues', exact: true }).click()
  const picker = page.getByRole('dialog', { name: 'Pull from GitHub' })
  await picker.getByRole('button', { name: 'octo/project' }).click()
  await expect(picker.getByText('No issues on this page.')).toBeVisible()
  await picker.getByRole('button', { name: 'Next page' }).click()
  await expect(picker.getByText('Maya Chen', { exact: true })).toBeVisible()
  await picker.getByRole('button', { name: '#42 Fix a timeout' }).click()
  await expect(picker.getByLabel('Issue preview')).toContainText(
    'Steps to reproduce.',
  )
  await picker.getByRole('button', { name: 'Draft in composer' }).click()

  const composer = page.getByRole('dialog', { name: 'New task' })
  const titleField = composer.getByLabel('Title')
  const descriptionField = composer.getByLabel('Description')
  const source = composer.getByRole('link', {
    name: 'Open GitHub issue octo/project#42',
  })
  await expect(titleField).toHaveValue('Fix a timeout')
  await expect(titleField).toBeFocused()
  await expect(descriptionField).toHaveValue(body)
  await expect(source).toHaveText('#42')
  await expect(source).toHaveAttribute(
    'href',
    'https://github.com/octo/project/issues/42',
  )
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 600 })
    await expect(composer).toBeInViewport({ ratio: 1 })
    const titleBounds = (await titleField.boundingBox())!
    const sourceBounds = (await source.boundingBox())!
    expect(titleBounds.x + titleBounds.width).toBeLessThan(sourceBounds.x)
    expect(titleBounds.y + titleBounds.height / 2).toBeCloseTo(
      sourceBounds.y + sourceBounds.height / 2,
      0,
    )
    expect(sourceBounds.x + sourceBounds.width).toBeLessThan(width)
  }

  const title = `Investigate the timeout ${Date.now()}`
  const description = 'Confirm which request timed out.'
  await titleField.fill(title)
  await descriptionField.fill(description)
  await composer.getByRole('button', { name: /^Project optional/ }).click()
  await composer
    .getByRole('button', {
      name: 'Select Browser fixture repository',
      exact: true,
    })
    .click()
  await composer.getByRole('button', { name: 'Add to backlog' }).click()
  await expect(composer).not.toBeVisible()
  await expect(pull).toBeFocused()

  const card = page.getByRole('article', { name: title })
  await expect(
    card.getByRole('link', { name: 'octo/project#42' }),
  ).toHaveAttribute('href', 'https://github.com/octo/project/issues/42')
  await page.reload()
  await expect(
    page.getByRole('button', { name: 'New Task', exact: true }),
  ).toBeEnabled()
  const backlogTab = page.getByRole('button', { name: /^Backlog \d/ })
  if (await backlogTab.isVisible()) await backlogTab.click()
  await card.getByRole('link', { name: `Open ${title}`, exact: true }).click()
  const workspace = page.getByRole('region', {
    name: title + ' #42',
    exact: true,
  })
  const issue = workspace.getByRole('link', { name: '#42', exact: true })
  await expect(issue).toHaveAttribute(
    'href',
    'https://github.com/octo/project/issues/42',
  )
  await expect(
    workspace.getByRole('tabpanel', { name: 'Conversation' }),
  ).toContainText(description)
  await workspace
    .getByRole('button', { name: 'Edit task', exact: true })
    .click()
  const editor = page.getByRole('dialog', { name: 'Edit task', exact: true })
  await expect(
    editor.getByRole('link', { name: 'Open GitHub issue octo/project#42' }),
  ).toHaveAttribute('href', 'https://github.com/octo/project/issues/42')
  await editor.getByLabel('Description').fill('Check the request timeout logs.')
  await editor.getByRole('button', { name: 'Save changes' }).click()
  await expect(editor).toHaveCount(0)
  await expect(issue).toHaveAttribute(
    'href',
    'https://github.com/octo/project/issues/42',
  )

  await workspace.getByRole('button', { name: 'Back to Board' }).click()
  await page.getByRole('button', { name: 'New Task', exact: true }).click()
  await expect(
    composer.getByRole('link', { name: /^Open GitHub issue/ }),
  ).toHaveCount(0)
})

test('filters a GitHub Projects board across repositories and imports the correct issue', async ({
  page,
}) => {
  await page.route('**/api/v1/connections/github/**', async (route) => {
    const request = route.request()
    if (request.method() === 'GET') return route.fallback()
    expect(request.headers()['x-csrftoken']).toBeTruthy()
    const path = new URL(request.url()).pathname
    const filters = request.postDataJSON()
    if (path.endsWith('/project-owners/')) {
      await route.fulfill({ json: { owners: ['octo', 'acme'] } })
    } else if (path.endsWith('/projects/')) {
      const items =
        filters.owner === 'acme'
          ? [{ id: 'PVT_roadmap', title: 'Platform Roadmap', number: 7 }]
          : []
      await route.fulfill({ json: { items, next: null } })
    } else if (path.endsWith('/project-issues/')) {
      expect(filters.project).toBe('PVT_roadmap')
      const items = [
        {
          repository: 'acme/platform',
          number: 42,
          title: 'Fix platform timeout',
          body: 'Platform details',
          assignees: [
            {
              login: 'maya',
              name: 'Maya Chen',
              avatar_url: 'https://avatars.githubusercontent.com/u/1',
            },
            {
              login: 'alex',
              name: 'Alex Morgan',
              avatar_url: 'https://avatars.githubusercontent.com/u/2',
            },
          ],
        },
        {
          repository: 'acme/tools',
          number: 42,
          title: 'Fix tools timeout',
          body: 'Tools details',
          assignees: [],
        },
      ].filter(
        (item) => !filters.repository || item.repository === filters.repository,
      )
      await route.fulfill({ json: { items, next: null } })
    } else {
      await route.fulfill({ json: { items: [], has_next: false } })
    }
  })

  await page.setViewportSize({ width: 390, height: 800 })
  await page.goto('/')
  await page.getByRole('button', { name: 'GitHub', exact: true }).click()
  await page.getByRole('button', { name: 'Import issues', exact: true }).click()
  const picker = page.getByRole('dialog', { name: 'Pull from GitHub' })
  await picker.getByRole('button', { name: 'GitHub Projects' }).click()
  await expect(picker.getByLabel('Owner')).toHaveValue('octo')
  await expect(picker.getByLabel('Owner').getByRole('option')).toHaveText([
    'octo',
    'acme',
    'Other owner...',
  ])
  await picker.getByLabel('Owner').selectOption('acme')
  await picker.getByRole('button', { name: 'Platform Roadmap' }).click()
  await expect(
    picker.getByRole('button', {
      name: /#42 Fix platform timeout.*acme\/platform/,
    }),
  ).toBeVisible()
  const toolsIssue = picker.getByRole('button', {
    name: /#42 Fix tools timeout.*acme\/tools/,
  })
  await expect(toolsIssue).toBeVisible()
  await expect(picker.getByText('Maya Chen', { exact: true })).toBeVisible()
  await expect(picker.getByText('Alex Morgan', { exact: true })).toBeVisible()
  await expect(toolsIssue.getByText('Unassigned')).toBeVisible()
  await expect(picker.locator('img.github-assignee-avatar')).toHaveCount(2)
  expect(
    await picker.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true)
  await picker.getByLabel('Repository', { exact: true }).fill('acme/tools')
  await picker.getByRole('button', { name: 'Apply repository filter' }).click()
  await expect(
    picker.getByText('Fix platform timeout', { exact: false }),
  ).toHaveCount(0)
  await toolsIssue.click()
  await picker.getByRole('button', { name: 'Draft in composer' }).click()
  const composer = page.getByRole('dialog', { name: 'New task' })
  await expect(composer.getByLabel('Title')).toHaveValue('Fix tools timeout')
  await expect(composer.getByLabel('Description')).toHaveValue('Tools details')
  await expect(
    composer.getByRole('link', { name: 'Open GitHub issue acme/tools#42' }),
  ).toHaveAttribute('href', 'https://github.com/acme/tools/issues/42')
  await composer.getByLabel('Description').clear()
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/v1/tasks/') &&
      response.request().method() === 'POST',
  )
  await composer.getByRole('button', { name: 'Add to backlog' }).click()
  expect((await (await saved).json()).description).toBe('')
})

test('keeps repository browsing usable if GitHub Projects needs more access', async ({
  page,
}) => {
  await page.route('**/api/v1/connections/github/**', async (route) => {
    if (route.request().method() === 'GET') return route.fallback()
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/project-owners/')) {
      await route.fulfill({ json: { owners: ['octo'] } })
    } else if (path.endsWith('/projects/')) {
      await route.fulfill({
        status: 503,
        json: {
          detail: 'GitHub Projects needs read:project access.',
          code: 'project_scope_required',
        },
      })
    } else {
      await route.fulfill({
        json: { items: [{ name: 'octo/project' }], has_next: false },
      })
    }
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'GitHub', exact: true }).click()
  await page.getByRole('button', { name: 'Import issues', exact: true }).click()
  const picker = page.getByRole('dialog', { name: 'Pull from GitHub' })
  await picker.getByRole('button', { name: 'GitHub Projects' }).click()
  await expect(picker.getByRole('alert')).toContainText('read:project')
  await picker
    .getByRole('button', { name: 'Repositories', exact: true })
    .click()
  await expect(
    picker.getByRole('button', { name: 'octo/project' }),
  ).toBeVisible()
})

test('adds selected issues once and marks duplicates when reopened', async ({
  page,
}) => {
  const items = [51, 52].map((number) => ({
    repository: 'octo/batch',
    number,
    title: 'Batch issue ' + number,
    body: `Issue ${number}\n\n- [ ] Check retries`,
  }))
  await page.route('**/api/v1/tasks/github-import/', async (route) => {
    const data = route.request().postDataJSON()
    const item = items.find((issue) => issue.number === data.number)!
    const csrf = route.request().headers()['x-csrftoken']
    const saved = await page.request.post('/api/v1/tasks/', {
      headers: { 'X-CSRFToken': csrf },
      data: {
        title: item.title,
        description: item.body,
        github_repository: item.repository,
        github_issue_number: item.number,
      },
    })
    expect(saved.ok()).toBeTruthy()
    await route.fulfill({
      json: { task: await saved.json(), created: true, start_error: '' },
    })
  })
  await page.route('**/api/v1/connections/github/browse/', (route) =>
    route.fulfill({
      json: {
        items: route.request().postDataJSON().repository
          ? items
          : [{ name: 'octo/batch' }],
        has_next: false,
      },
    }),
  )
  await page.goto('/')
  const browse = async () => {
    await page.getByRole('button', { name: 'GitHub', exact: true }).click()
    await page
      .getByRole('button', { name: 'Import issues', exact: true })
      .click()
    await page.getByRole('button', { name: 'octo/batch' }).click()
  }
  await browse()
  for (const item of items)
    await page.getByLabel('Select octo/batch#' + item.number).check()
  await page.getByRole('button', { name: 'Review 2 issues' }).click()
  await page.getByRole('button', { name: 'Add 2 to backlog' }).click()
  await expect(page.getByRole('article', { name: /Batch issue/ })).toHaveCount(
    2,
  )
  for (const item of items) {
    await page
      .getByRole('link', { name: `Open ${item.title}`, exact: true })
      .click()
    await page.getByRole('button', { name: 'Edit task', exact: true }).click()
    const editor = page.getByRole('dialog', { name: 'Edit task' })
    await expect(editor.getByLabel('Description')).toHaveValue(item.body)
    await editor.getByRole('button', { name: 'Cancel', exact: true }).click()
    await page.getByRole('button', { name: 'Back to Board' }).click()
  }
  await browse()
  await expect(page.getByText('Already on board')).toHaveCount(2)
})
