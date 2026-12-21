import { expect, test as base } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

const test = base.extend<{ projectFolder: string }>({
  projectFolder: async ({ browserName }, provideFolder) => {
    const directory = await mkdtemp(
      path.join(
        await realpath(tmpdir()),
        `torchbearer-project-${browserName}-`,
      ),
    )
    await mkdir(path.join(directory, 'child'))
    try {
      await provideFolder(directory)
    } finally {
      // Windows can hold a temporary checkout open while Git finishes a request.
      await rm(directory, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 250,
      })
    }
  },
})

async function openTask(page: Page, title: string) {
  await page.goto('/')
  await page.getByRole('button', { name: 'New Task', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New task', exact: true })
  await dialog.getByLabel('Title', { exact: false }).fill(title)
  return dialog
}

function projectTrigger(dialog: Locator) {
  return dialog.getByRole('button', { name: /^Project optional/ })
}

async function openAdd(dialog: Locator) {
  await projectTrigger(dialog).click()
  await dialog
    .getByRole('button', { name: '+ Add Project', exact: true })
    .click()
}

async function addLocal(dialog: Locator, folder: string, name: string) {
  await openAdd(dialog)
  const browser = dialog.getByRole('region', { name: 'Browse local folders' })
  await browser
    .getByRole('button', { name: 'Enter a path', exact: true })
    .click()
  await browser.getByLabel('Browse folders on this machine').fill(folder)
  await browser.getByLabel('Browse folders on this machine').press('Enter')
  await expect(browser.locator('.folder-current')).toContainText(folder)
  await browser.getByRole('button', { name: 'Use this folder' }).click()
  await dialog.getByLabel('Project name', { exact: false }).fill(name)
  await dialog.getByRole('button', { name: 'Add and select project' }).click()
  await expect(projectTrigger(dialog)).toContainText(name)
}

async function browseFrom(page: Page, home: string) {
  // Give the initial folder requests an established CSRF cookie.
  expect((await page.request.get('/api/v1/csrf/')).ok()).toBe(true)
  await page.route('**/api/v1/projects/folders/', async (route) => {
    const destination = route.request().postDataJSON().path ?? home
    const response = await route.fetch({ postData: { path: destination } })
    await route.fulfill({
      response,
      json: {
        ...(await response.json()),
        locations: [
          { name: 'Home', path: home },
          { name: 'Desktop', path: path.join(home, 'Desktop') },
        ],
      },
    })
  })
}

test('saves the checkout and base branch chosen in New Task', async ({
  page,
}) => {
  await page.route('**/api/v1/projects/*/branches/', (route) =>
    route.fulfill({
      status: 503,
      json: { detail: 'Git branches unavailable' },
    }),
  )
  const dialog = await openTask(page, 'Worktree from a different branch')
  await projectTrigger(dialog).click()
  await dialog
    .getByRole('button', { name: 'Select Browser fixture repository' })
    .click()
  const checkout = dialog.getByLabel('Checkout', { exact: true })
  const baseBranch = dialog.getByLabel('Base branch', { exact: true })
  await expect(checkout).toHaveValue('worktree')
  const retry = dialog.getByRole('button', { name: 'Retry branches' })
  await expect(retry).toBeVisible()
  await expect(checkout.locator('option[value="local"]')).toBeDisabled()
  await page.unroute('**/api/v1/projects/*/branches/')
  await retry.click()
  await expect(
    baseBranch.locator('option', { hasText: 'Current checkout (main)' }),
  ).toHaveCount(1)
  await baseBranch.selectOption('browser-base')
  const save = () =>
    page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/v1/tasks/') &&
        response.request().method() === 'POST',
    )
  const worktreeResponse = save()
  await dialog.getByRole('button', { name: 'Add to backlog' }).click()
  expect(await (await worktreeResponse).json()).toMatchObject({
    workspace_mode: 'worktree',
    base_branch: 'browser-base',
  })
  await expect(dialog).not.toBeVisible()

  await page.getByRole('button', { name: 'New Task', exact: true }).click()
  await dialog.getByLabel('Title').fill('Work on the local checkout')
  await expect(checkout.locator('option[value="local"]')).toBeEnabled()
  await dialog.getByText(/Customize/).click()
  await checkout.selectOption('local')
  await expect(baseBranch).toHaveCount(0)
  const localResponse = save()
  await dialog.getByRole('button', { name: 'Add to backlog' }).click()
  expect(await (await localResponse).json()).toMatchObject({
    workspace_mode: 'local',
    base_branch: '',
  })
  await expect(dialog).not.toBeVisible()
})

for (const width of [1280, 390]) {
  test(`selects a repository through the explorer without a path at ${width}px`, async ({
    page,
    projectFolder,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 844 })
    const desktop = path.join(projectFolder, 'Desktop')
    const repository = path.join(desktop, 'Sample repository')
    const worktree = path.join(desktop, 'Linked worktree')
    await mkdir(path.join(repository, '.git'), { recursive: true })
    await mkdir(worktree)
    await writeFile(
      path.join(worktree, '.git'),
      'gitdir: /fixture/worktrees/linked',
    )
    await mkdir(path.join(desktop, 'Ordinary folder'))
    await browseFrom(page, projectFolder)
    const title = `Explorer task ${width} ${Date.now()}`
    const dialog = await openTask(page, title)
    await openAdd(dialog)
    const browser = dialog.getByRole('region', { name: 'Browse local folders' })
    await expect(browser).toBeVisible()
    await expect(dialog.getByLabel('Local folder path')).toHaveCount(0)
    await expect(
      browser.getByLabel('Browse folders on this machine'),
    ).toHaveCount(0)
    await expect(
      browser.getByRole('searchbox', { name: 'Filter folders' }),
    ).toBeFocused()
    await browser
      .getByRole('navigation', { name: 'Folder locations' })
      .getByRole('button', { name: 'Desktop', exact: true })
      .click()
    await expect(browser.locator('.folder-row')).toHaveText([
      '▱Linked worktreeGit repository›',
      '▱Sample repositoryGit repository›',
      '▱Ordinary folder›',
    ])
    const filter = browser.getByRole('searchbox', { name: 'Filter folders' })
    await filter.fill('missing-folder')
    await expect(
      browser.getByText('No folders match your filter.'),
    ).toBeVisible()
    await filter.fill('sample')
    await expect(browser.locator('.folder-row')).toHaveCount(1)
    await filter.fill('')
    await browser.scrollIntoViewIfNeeded()
    await page.screenshot({
      path: testInfo.outputPath('local-project-explorer.png'),
      fullPage: true,
    })
    const explorer = page.getByRole('dialog', { name: 'Choose a local folder' })
    expect(
      await explorer.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true)
    await browser
      .getByRole('button', { name: 'Open Sample repository', exact: true })
      .focus()
    await page.keyboard.press('Enter')
    await expect(filter).toBeFocused()
    await expect(browser.locator('.folder-current')).toContainText(repository)
    await expect(browser.locator('.folder-current')).toContainText(
      'Git repository',
    )
    await browser
      .getByRole('navigation', { name: 'Folder breadcrumbs' })
      .getByRole('button', { name: 'Desktop', exact: true })
      .click()
    await browser
      .getByRole('button', { name: 'Parent folder', exact: false })
      .click()
    await expect(browser.locator('.folder-current')).toContainText(
      projectFolder,
    )
    await browser
      .getByRole('navigation', { name: 'Folder locations' })
      .getByRole('button', { name: 'Desktop', exact: true })
      .click()
    await browser
      .getByRole('button', { name: 'Open Ordinary folder', exact: true })
      .click()
    await expect(browser.locator('.folder-current')).toContainText(
      'Current folder',
    )
    await expect(
      browser.getByRole('button', { name: 'Use this folder' }),
    ).toBeEnabled()
    await browser
      .getByRole('button', { name: 'Parent folder', exact: false })
      .click()
    await browser
      .getByRole('button', { name: 'Open Sample repository', exact: true })
      .click()
    await browser.getByRole('button', { name: 'Use this folder' }).click()
    await expect(dialog.locator('.selected-project-folder')).toContainText(
      repository,
    )
    await expect(
      dialog.getByRole('button', { name: 'Change folder' }),
    ).toBeFocused()
    await dialog.getByRole('button', { name: 'Change folder' }).click()
    await expect(browser.locator('.folder-current')).toContainText(repository)
    await browser
      .getByRole('searchbox', { name: 'Filter folders' })
      .press('Escape')
    await expect(browser).toHaveCount(0)
    await expect(dialog).toBeVisible()
    await expect(dialog.locator('.selected-project-folder')).toContainText(
      repository,
    )
    const name = `Explorer project ${width} ${Date.now()}`
    await dialog.getByLabel('Project name', { exact: false }).fill(name)
    await dialog.getByRole('button', { name: 'Add and select project' }).click()
    await expect(projectTrigger(dialog)).toContainText(name)
    await expect(dialog.getByLabel('Title', { exact: false })).toHaveValue(
      title,
    )
  })
}

test('prevents stale selection while loading and recovers from a folder access error', async ({
  page,
  projectFolder,
}) => {
  await browseFrom(page, projectFolder)
  const dialog = await openTask(page, 'Keep the explorer draft')
  await openAdd(dialog)
  const browser = dialog.getByRole('region', { name: 'Browse local folders' })
  await expect(
    browser.getByRole('button', { name: 'Use this folder' }),
  ).toBeEnabled()
  let finish!: () => void
  const pending = new Promise<void>((resolve) => {
    finish = resolve
  })
  let fail = true
  await page.route('**/api/v1/projects/folders/', async (route) => {
    if (
      route.request().postDataJSON().path !==
        path.join(projectFolder, 'child') ||
      !fail
    )
      return route.fallback()
    await pending
    await route.fulfill({
      status: 400,
      json: { path: ['This folder cannot be read. Choose another folder.'] },
    })
  })
  await browser.getByRole('button', { name: 'Open child', exact: true }).click()
  await expect(browser.getByText('Loading folders…')).toBeVisible()
  await expect(
    browser.getByRole('button', { name: 'Use this folder' }),
  ).toBeDisabled()
  await expect(
    dialog.getByRole('button', { name: 'Add and select project' }),
  ).toBeDisabled()
  finish()
  await expect(browser.getByRole('alert')).toContainText('cannot be read')
  await expect(
    browser.getByRole('button', { name: 'Use this folder' }),
  ).toBeDisabled()
  fail = false
  await browser.getByRole('button', { name: 'Retry folder' }).click()
  await expect(browser.locator('.folder-current')).toContainText(
    path.join(projectFolder, 'child'),
  )
  await expect(
    browser.getByRole('button', { name: 'Use this folder' }),
  ).toBeEnabled()
  await browser.getByRole('button', { name: 'Cancel browsing' }).click()
  await expect(browser).toHaveCount(0)
  await expect(
    dialog.getByRole('button', { name: '+ Add Project', exact: true }),
  ).toBeVisible()
  await expect(dialog.getByLabel('Title', { exact: false })).toHaveValue(
    'Keep the explorer draft',
  )
})

test('browses and adds a project, retains the draft, and saves a reusable association', async ({
  page,
  projectFolder,
}) => {
  const title = `Project task ${Date.now()}`
  const name = `Browsable ${Date.now()} project`
  const dialog = await openTask(page, title)
  await dialog
    .getByLabel('Description', { exact: false })
    .fill('Keep this context while adding a project.')
  await openAdd(dialog)
  const browser = dialog.getByRole('region', { name: 'Browse local folders' })
  await expect(browser).toBeVisible()
  await browser
    .getByRole('button', { name: 'Enter a path', exact: true })
    .click()
  await browser.getByLabel('Browse folders on this machine').fill(projectFolder)
  await browser.getByLabel('Browse folders on this machine').press('Enter')
  await browser.getByRole('button', { name: 'child', exact: false }).click()
  await expect(
    browser.getByLabel('Browse folders on this machine'),
  ).toHaveValue(path.join(projectFolder, 'child'))
  await browser
    .getByRole('button', { name: 'Parent folder', exact: false })
    .click()
  await expect(
    browser.getByLabel('Browse folders on this machine'),
  ).toHaveValue(projectFolder)
  await browser.getByRole('button', { name: 'Use this folder' }).click()
  await expect(dialog.locator('.selected-project-folder')).toContainText(
    projectFolder,
  )
  await dialog.getByLabel('Project name', { exact: false }).fill(name)
  await dialog.getByRole('button', { name: 'Add and select project' }).click()
  await expect(projectTrigger(dialog)).toContainText(name)
  await expect(projectTrigger(dialog).locator('.project-emblem')).toHaveText(
    'BP',
  )
  await expect(dialog.getByLabel('Title', { exact: false })).toHaveValue(title)
  await expect(dialog.getByLabel('Description', { exact: false })).toHaveValue(
    'Keep this context while adding a project.',
  )
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await page.getByRole('button', { name: 'New Task', exact: true }).click()
  await expect(projectTrigger(dialog)).toContainText(name)
  await dialog.getByRole('button', { name: 'Add to backlog' }).click()
  const card = page.getByRole('article', { name: title, exact: true })
  await expect(card).toContainText(name)
  await page.reload()
  await expect(card).toContainText(name)

  await page.getByRole('button', { name: 'New Task', exact: true }).click()
  await projectTrigger(dialog).click()
  const search = dialog.getByRole('searchbox', { name: 'Search projects' })
  await expect(search).toBeFocused()
  await search.fill(projectFolder)
  const savedProject = dialog.getByRole('button', {
    name: `Select ${name}`,
    exact: true,
  })
  await expect(savedProject.locator('.project-emblem')).toHaveText('BP')
  await search.fill('no-such-project-xyz')
  await expect(dialog.getByText('No projects match your search.')).toBeVisible()
  await search.fill(name.toUpperCase())
  await search.press('Enter')
  await expect(projectTrigger(dialog)).toContainText(name)
  await expect(projectTrigger(dialog)).toBeFocused()
  await expect(dialog).toBeVisible()
  await projectTrigger(dialog).click()
  await page.keyboard.press('Escape')
  await expect(
    dialog.getByRole('region', { name: 'Project picker' }),
  ).toHaveCount(0)
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).not.toBeVisible()
})

test('renames and removes a saved project while preserving its task', async ({
  page,
  projectFolder,
}) => {
  const title = `Keep project history ${Date.now()}`
  const name = `Managed project ${Date.now()}`
  const renamed = `${name} renamed`
  const dialog = await openTask(page, title)
  await addLocal(dialog, projectFolder, name)
  await dialog.getByRole('button', { name: 'Add to backlog' }).click()
  const card = page.getByRole('article', { name: title, exact: true })
  await page.getByRole('button', { name: 'New Task', exact: true }).click()
  await projectTrigger(dialog).click()
  await dialog
    .getByRole('button', { name: 'Manage projects', exact: true })
    .click()
  await dialog
    .getByRole('button', { name: `Rename ${name}`, exact: true })
    .click()
  await dialog.getByLabel('New project name').fill(renamed)
  await dialog.getByRole('button', { name: 'Save name' }).click()
  await expect(projectTrigger(dialog)).toContainText(renamed)
  await expect(card).toContainText(renamed)
  page.once('dialog', (prompt) => prompt.dismiss())
  await dialog
    .getByRole('button', { name: `Remove ${renamed}`, exact: true })
    .click()
  await expect(
    dialog.getByRole('button', { name: `Rename ${renamed}`, exact: true }),
  ).toBeVisible()
  page.once('dialog', (prompt) => prompt.accept())
  await dialog
    .getByRole('button', { name: `Remove ${renamed}`, exact: true })
    .click()
  await expect(projectTrigger(dialog)).toContainText('Select a project')
  await expect(
    dialog.getByRole('button', { name: `Rename ${renamed}`, exact: true }),
  ).toHaveCount(0)
  await expect(card).toContainText('Removed project')
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await page.reload()
  await expect(card).toContainText(renamed)
  await expect(card).toContainText('Removed project')
  await page.getByRole('button', { name: 'New Task', exact: true }).click()
  await projectTrigger(dialog).click()
  await expect(
    dialog.getByRole('button', { name: `Select ${renamed}`, exact: true }),
  ).toHaveCount(0)
})

test('keeps the draft when adding an already saved folder', async ({
  page,
  projectFolder,
}) => {
  const title = `Retain project draft ${Date.now()}`
  const name = `Duplicate project ${Date.now()}`
  const dialog = await openTask(page, title)
  await addLocal(dialog, projectFolder, name)
  await openAdd(dialog)
  const browser = dialog.getByRole('region', { name: 'Browse local folders' })
  await browser
    .getByRole('button', { name: 'Enter a path', exact: true })
    .click()
  await browser
    .getByLabel('Browse folders on this machine')
    .fill('missing-relative-folder')
  await browser.getByLabel('Browse folders on this machine').press('Enter')
  await expect(dialog.getByRole('alert')).toContainText('absolute')
  await expect(dialog.getByLabel('Title', { exact: false })).toHaveValue(title)
  await browser.getByLabel('Browse folders on this machine').fill(projectFolder)
  await browser.getByLabel('Browse folders on this machine').press('Enter')
  await expect(browser.locator('.folder-current')).toContainText(projectFolder)
  await browser.getByRole('button', { name: 'Use this folder' }).click()
  await dialog.getByRole('button', { name: 'Add and select project' }).click()
  await expect(projectTrigger(dialog)).toContainText(name)
  await expect(dialog.getByLabel('Title', { exact: false })).toHaveValue(title)
  await projectTrigger(dialog).click()
  await dialog.getByRole('button', { name: 'No project', exact: false }).click()
  await dialog.getByRole('button', { name: 'Add to backlog' }).click()
  await expect(
    page.getByRole('article', { name: title, exact: true }),
  ).toBeVisible()
})

test('recovers from project loading failure and still allows unassigned tasks', async ({
  page,
}) => {
  await page.route('**/api/v1/projects/?state=all', (route) =>
    route.abort('failed'),
  )
  const title = `Unassigned during outage ${Date.now()}`
  const dialog = await openTask(page, title)
  await expect(dialog.getByRole('alert')).toContainText(
    'Could not reach the local service',
  )
  await dialog.getByRole('button', { name: 'Add to backlog' }).click()
  await expect(
    page.getByRole('article', { name: title, exact: true }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'New Task', exact: true }).click()
  await page.unroute('**/api/v1/projects/?state=all')
  await dialog.getByRole('button', { name: 'Retry projects' }).click()
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  await projectTrigger(dialog).click()
  await expect(dialog.getByText('Loading projects…')).toHaveCount(0)
  await expect(
    dialog.getByRole('button', { name: '+ Add Project', exact: true }),
  ).toBeEnabled()
})

test('preserves selection and allows retry after rename and removal fail', async ({
  page,
  projectFolder,
}) => {
  const name = `Retry managed project ${Date.now()}`
  const dialog = await openTask(page, `Retry management ${Date.now()}`)
  await addLocal(dialog, projectFolder, name)
  await projectTrigger(dialog).click()
  await dialog
    .getByRole('button', { name: 'Manage projects', exact: true })
    .click()
  await page.route('**/api/v1/projects/*/', (route) =>
    route.fulfill({
      status: 500,
      json: { detail: 'Project update failed. Try again.' },
    }),
  )
  await dialog
    .getByRole('button', { name: `Rename ${name}`, exact: true })
    .click()
  await dialog.getByLabel('New project name').fill(`${name} updated`)
  await dialog.getByRole('button', { name: 'Save name' }).click()
  await expect(dialog.getByRole('alert')).toHaveText(
    'Project update failed. Try again.',
  )
  await expect(dialog.getByLabel('New project name')).toHaveValue(
    `${name} updated`,
  )
  await expect(projectTrigger(dialog)).toContainText(name)
  await dialog.getByRole('button', { name: 'Cancel rename' }).click()
  page.once('dialog', (prompt) => prompt.accept())
  await dialog
    .getByRole('button', { name: `Remove ${name}`, exact: true })
    .click()
  await expect(dialog.getByRole('alert')).toHaveText(
    'Project update failed. Try again.',
  )
  await expect(
    dialog.getByRole('button', { name: `Rename ${name}`, exact: true }),
  ).toBeVisible()
  await page.unroute('**/api/v1/projects/*/')
  page.once('dialog', (prompt) => prompt.accept())
  await dialog
    .getByRole('button', { name: `Remove ${name}`, exact: true })
    .click()
  await expect(projectTrigger(dialog)).toContainText('Select a project')
})

test('validates the URL and returns to an editable draft while cloning', async ({
  page,
  projectFolder,
}) => {
  const title = `Clone task draft ${Date.now()}`
  const dialog = await openTask(page, title)
  await openAdd(dialog)
  await dialog
    .getByRole('region', { name: 'Browse local folders' })
    .getByRole('button', { name: 'Clone a Git URL', exact: true })
    .click()
  await dialog
    .getByLabel('Git URL', { exact: true })
    .fill('file:///invalid/repo')
  await dialog
    .getByLabel('Clone destination')
    .fill(path.join(projectFolder, 'clone'))
  await dialog.getByRole('button', { name: 'Clone and select project' }).click()
  await expect(dialog.getByRole('alert')).toContainText('HTTPS or SSH')
  await expect(dialog.getByLabel('Title', { exact: false })).toHaveValue(title)
  await dialog
    .getByLabel('Git URL', { exact: true })
    .fill('https://example.com/owner/project.git')
  let finishClone!: () => void
  const cloneFinished = new Promise<void>((resolve) => {
    finishClone = resolve
  })
  const project = {
    id: 'b90a5c3e-0059-4c43-b953-9f4327212ca8',
    name: 'Cloned project',
    emblem: { monogram: 'CP', color: '#0369a1' },
    path: path.join(projectFolder, 'clone'),
    archived: false,
    removed: false,
    archived_at: null,
    pinned_at: null,
    revision: 0,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }
  const operation = {
    id: 'clone-operation',
    project_id: project.id,
    state: 'running',
    stage: 'receiving',
    progress: 30,
    cancel_requested: false,
    stalled: false,
    worker_interrupted: false,
    error: '',
    attempt: 1,
  }
  await page.route('**/api/v1/projects/clones/', async (route) => {
    if (route.request().method() !== 'POST')
      return route.fulfill({ json: [operation] })
    expect(route.request().postDataJSON()).toMatchObject({
      url: 'https://example.com/owner/project.git',
      path: project.path,
    })
    await cloneFinished
    await route.fulfill({ status: 202, json: { project, operation } })
  })
  await dialog.getByRole('button', { name: 'Clone and select project' }).click()
  await expect(
    dialog.getByRole('button', { name: 'Queueing clone…' }),
  ).toBeDisabled()
  await expect(
    dialog.getByRole('button', { name: 'Add to backlog' }),
  ).toBeDisabled()
  await expect(
    dialog.getByRole('button', { name: 'Cancel', exact: true }),
  ).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
  finishClone()
  await expect(projectTrigger(dialog)).toContainText('Cloned project')
  await expect(projectTrigger(dialog).locator('.project-emblem')).toHaveText(
    'CP',
  )
  await expect(
    dialog.getByRole('progressbar', { name: 'Clone progress' }),
  ).toHaveAttribute('value', '30')
  await expect(dialog.getByLabel('Title', { exact: false })).toHaveValue(title)
  await expect(
    dialog.getByRole('button', { name: 'Add to backlog' }),
  ).toBeEnabled()
})

test('adds from the sidebar and scopes the board with saved defaults', async ({
  page,
  projectFolder,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  const projects = page.getByRole('navigation', {
    name: 'Projects',
    exact: true,
  })
  await projects
    .getByRole('button', { name: 'Add Project', exact: true })
    .click()
  const explorer = page.getByRole('dialog', { name: 'Choose a local folder' })
  await explorer
    .getByRole('button', { name: 'Enter a path', exact: true })
    .click()
  await explorer
    .getByLabel('Browse folders on this machine')
    .fill(projectFolder)
  await explorer.getByLabel('Browse folders on this machine').press('Enter')
  await expect(explorer.locator('.folder-current')).toContainText(projectFolder)
  await explorer.getByRole('button', { name: 'Use this folder' }).click()
  const add = page.getByRole('dialog', { name: 'Add project', exact: true })
  await add.getByLabel('Project name').fill('Scoped project')
  await add.getByRole('button', { name: 'Add and select project' }).click()
  await expect(page).toHaveURL(/project=/)
  await expect(
    page.getByRole('heading', { name: 'Scoped project', exact: true }),
  ).toBeVisible()
  const scopedBoard = page.url()
  await projects.getByRole('button', { name: 'Projects', exact: true }).click()
  await expect(
    projects
      .locator('.project-sidebar-row')
      .filter({ hasText: 'Scoped project' })
      .locator('.project-emblem'),
  ).toHaveText('SP')
  await expect(projects.getByLabel('Actions for Scoped project')).toHaveCount(0)
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await projects
    .getByRole('link', { name: 'Scoped project', exact: true })
    .click()
  await expect(page).toHaveURL(/settings\?project=/)
  const form = page.getByRole('form', { name: 'Project defaults' })
  await expect(form.locator('.project-emblem')).toHaveText('SP')
  await expect(
    form.getByText('Automatic emblem', { exact: true }),
  ).toBeVisible()
  await expect(
    form.getByLabel('Default approach').locator('option'),
  ).toHaveText(['Application default', 'Frontier', 'Local Only'])
  await expect(
    form.getByLabel('Default frontier agent').locator('option'),
  ).toHaveText([
    'Application default',
    'Codex',
    'Claude Code',
    /^Antigravity(?: · Not installed)?$/,
    /^OpenCode(?: · Not installed)?$/,
  ])
  await page.getByLabel('Default approach').selectOption('local_only')
  await page.getByLabel('Default work type').selectOption('bug')
  await page.getByRole('button', { name: 'Save project defaults' }).click()
  await expect(page.getByText('Project settings saved.')).toBeVisible()
  await page.getByRole('button', { name: 'Open project', exact: true }).click()
  await page.getByRole('button', { name: 'New Task', exact: true }).click()
  const task = page.getByRole('dialog', { name: 'New task', exact: true })
  const selectedAgent = task
    .getByRole('group', { name: 'Agent', exact: true })
    .getByRole('button', { pressed: true })
  await expect(selectedAgent).toHaveAccessibleName('Pi')
  await expect(task.getByLabel('Work type')).toHaveValue('bug')
  await expect(projectTrigger(task)).toContainText('Scoped project')
  await task.getByText(/Customize/).click()
  await expect(task.getByLabel('Approach')).toHaveCount(0)
  await expect(task.getByLabel('Frontier agent')).toHaveCount(0)
  await task.getByRole('button', { name: 'Claude Code', exact: true }).click()
  await expect(selectedAgent).toHaveAccessibleName('Claude Code')
  await task.getByLabel('Work type').selectOption('maintenance')
  await task.getByRole('button', { name: 'Use project defaults' }).click()
  await expect(selectedAgent).toHaveAccessibleName('Pi')
  await expect(task.getByLabel('Work type')).toHaveValue('bug')
  await expect(projectTrigger(task).locator('.project-emblem')).toHaveText('SP')
  await task.getByLabel('Title').fill('Project-scoped task')
  const created = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/v1/tasks/') &&
      response.request().method() === 'POST',
  )
  await task.getByRole('button', { name: 'Add to backlog' }).click()
  expect(await (await created).json()).toMatchObject({
    routing_mode: 'local_only',
    frontier_agent: null,
    work_type: 'bug',
  })
  await expect(
    page.getByRole('article', { name: 'Project-scoped task', exact: true }),
  ).toBeVisible()
  const otherProjectTask = page.getByRole('article', {
    name: 'Existing task needs routing',
    exact: true,
  })
  await expect(otherProjectTask).toHaveCount(0)
  await projects
    .getByRole('link', { name: 'All projects', exact: true })
    .click()
  await expect(page).toHaveURL('/')
  await page.getByRole('button', { name: /^Needs you / }).click()
  await expect(otherProjectTask).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(scopedBoard)
  await page.getByRole('button', { name: /^Backlog / }).click()
  await expect(
    page.getByRole('article', { name: 'Project-scoped task', exact: true }),
  ).toBeVisible()
})

test('shows a generated emblem when creating a managed project', async ({
  page,
}) => {
  const dialog = await openTask(page, 'Task for a new project')
  await openAdd(dialog)
  await dialog
    .getByRole('region', { name: 'Browse local folders' })
    .getByRole('button', { name: 'New project', exact: true })
    .click()
  await dialog.getByLabel('Project name').fill('Release Tools')
  await dialog
    .getByRole('button', { name: 'Create project', exact: true })
    .click()
  await expect(projectTrigger(dialog).locator('.project-emblem')).toHaveText(
    'RT',
  )
})

test('shows an emblem as soon as a GitHub clone is queued', async ({
  page,
  projectFolder,
}) => {
  await page.route('**/api/v1/connections/github/', (route) =>
    route.fulfill({
      json: {
        available: true,
        account: { login: 'fixture', reauthorization_required: false },
      },
    }),
  )
  const url = 'https://github.com/fixture/release-tools.git'
  await page.route('**/api/v1/projects/github/', (route) =>
    route.fulfill({
      json: {
        repositories: [{ name: 'fixture/release-tools', clone_url: url }],
        next: null,
      },
    }),
  )
  const destination = path.join(projectFolder, 'release-tools')
  const project = {
    id: '24308195-6cea-4aa6-8c3a-8138a9557b92',
    name: 'Release Tools',
    path: destination,
    emblem: { monogram: 'RT', color: '#0369a1' },
  }
  const operation = {
    id: '3fa4c174-e4c3-4cb3-9d7e-7c8106f15ba8',
    project_id: project.id,
    state: 'queued',
    stage: 'queued',
    progress: null,
  }
  await page.route('**/api/v1/projects/clones/', (route) => {
    if (route.request().method() === 'GET') {
      return route.fulfill({ json: [operation] })
    }
    expect(route.request().postDataJSON()).toMatchObject({
      url,
      path: destination,
      name: project.name,
    })
    return route.fulfill({ status: 202, json: { project, operation } })
  })
  const dialog = await openTask(page, 'Task for a GitHub project')
  await openAdd(dialog)
  await dialog
    .getByRole('region', { name: 'Browse local folders' })
    .getByRole('button', { name: 'GitHub', exact: true })
    .click()
  await dialog.getByRole('button', { name: 'Browse repositories' }).click()
  await dialog.getByRole('button', { name: 'fixture/release-tools' }).click()
  await dialog.getByLabel('Clone destination').fill(destination)
  await dialog.getByLabel('Project name').fill(project.name)
  await dialog.getByRole('button', { name: 'Clone and select project' }).click()
  await expect(projectTrigger(dialog).locator('.project-emblem')).toHaveText(
    'RT',
  )
  await expect(dialog.getByText('Clone queued')).toBeVisible()
})

test('switches a saved custom emblem to automatic without saving draft defaults', async ({
  page,
  projectFolder,
}) => {
  const { csrfToken } = await (await page.request.get('/api/v1/csrf/')).json()
  const headers = { 'X-CSRFToken': csrfToken }
  const added = await page.request.post('/api/v1/projects/', {
    headers,
    data: { path: projectFolder, name: 'Custom emblem' },
  })
  expect(added.ok()).toBeTruthy()
  const project = await added.json()
  const projectApi = `/api/v1/projects/${project.id}/`
  const updated = await page.request.patch(projectApi, {
    headers,
    data: { revision: project.revision, icon: 'tool', color: 'purple' },
  })
  expect(updated.ok()).toBeTruthy()

  await page.goto(`/settings?project=${project.id}`)
  const form = page.getByRole('form', { name: 'Project defaults' })
  await expect(form.locator('.project-icon')).toHaveAttribute(
    'data-color',
    'purple',
  )
  await form.getByLabel('Default approach').selectOption('local_only')
  await form.getByRole('button', { name: 'Use automatic emblem' }).click()
  await expect(form.locator('.project-emblem')).toHaveText('CE')
  await expect(form.getByLabel('Default approach')).toHaveValue('local_only')
  expect(await (await page.request.get(projectApi)).json()).toMatchObject({
    default_routing_mode: null,
    emblem: { monogram: 'CE' },
  })
  await form.getByRole('button', { name: 'Save project defaults' }).click()
  await expect(form.getByText('Project settings saved.')).toBeVisible()
  await page.reload()
  await expect(form.locator('.project-emblem')).toHaveText('CE')
  await expect(form.getByLabel('Default approach')).toHaveValue('local_only')
})

test('keeps the folder and clone flows within a narrow viewport', async ({
  page,
  projectFolder,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const dialog = await openTask(page, 'Choose a mobile project')
  await openAdd(dialog)
  await dialog
    .getByRole('region', { name: 'Browse local folders' })
    .getByRole('button', { name: 'Clone a Git URL', exact: true })
    .click()
  await dialog
    .getByLabel('Git URL', { exact: true })
    .fill('https://github.com/example/project.git')
  await dialog.getByRole('button', { name: 'Browse parent' }).click()
  const browser = dialog.getByRole('region', { name: 'Browse local folders' })
  await browser
    .getByRole('button', { name: 'Enter a path', exact: true })
    .click()
  await browser.getByLabel('Browse folders on this machine').fill(projectFolder)
  await browser.getByRole('button', { name: 'Go', exact: true }).click()
  await expect(
    browser.getByLabel('Browse folders on this machine'),
  ).toHaveValue(projectFolder)
  await browser.getByRole('button', { name: 'Use this folder' }).click()
  await expect(dialog.getByLabel('Clone destination')).toHaveValue(
    path.join(projectFolder, 'project'),
  )
  const bounds = await dialog.boundingBox()
  expect(bounds!.x).toBeGreaterThanOrEqual(0)
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390)
  expect(
    await dialog.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true)
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true)
  await page.screenshot({
    path: testInfo.outputPath('project-picker-mobile.png'),
    fullPage: true,
  })
})
