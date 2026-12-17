const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs/promises')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { _electron: electron } = require('../frontend/node_modules/playwright')

const cloneUrl = 'https://torchbearer-fixture.invalid/repo.git'

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return server.address().port
}

async function close(server) {
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
}

async function checkClone(board, destination) {
  const result = await board.evaluate(
    async ({ cloneUrl, destination }) => {
      const { csrfToken } = await (await fetch('/api/v1/csrf/')).json()
      const response = await fetch('/api/v1/projects/', {
        method: 'POST',
        headers: {
          'X-CSRFToken': csrfToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          source: 'clone',
          path: destination,
          url: cloneUrl,
        }),
        signal: AbortSignal.timeout(15_000),
      })
      return { status: response.status, body: await response.json() }
    },
    { cloneUrl, destination },
  )
  assert.equal(result.status, 201, JSON.stringify(result.body))
  assert.equal(
    (await fs.readFile(path.join(destination, 'README.md'), 'utf8')).trim(),
    '# Desktop test',
  )
}

async function checkPlanning(
  board,
  repositoryPath,
  checkoutStarted,
  checkoutContinue,
) {
  const task = await board.evaluate(async (repositoryPath) => {
    const { csrfToken } = await (await fetch('/api/v1/csrf/')).json()
    async function create(resource, body) {
      const response = await fetch(`/api/v1/${resource}/`, {
        method: 'POST',
        headers: {
          'X-CSRFToken': csrfToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) throw new Error(await response.text())
      return response.json()
    }
    const repository = await create('repositories', { path: repositoryPath })
    return create('tasks', {
      title: 'Desktop planning smoke test',
      repository: repository.id,
      work_type: 'feature',
    })
  }, repositoryPath)
  const card = board.getByRole('article', { name: task.title, exact: true })
  await card
    .getByRole('link', { name: `Open ${task.title}`, exact: true })
    .click()
  const workspace = board.getByRole('region', {
    name: task.title,
    exact: true,
  })
  await workspace
    .getByRole('button', { name: 'Start planning', exact: true })
    .click()
  try {
    const deadline = Date.now() + 10_000
    while (!(await fs.stat(checkoutStarted).catch(() => null))) {
      assert.ok(Date.now() < deadline, 'Git did not reach the checkout hook')
      await delay(100)
    }
    assert.equal(
      await board.evaluate(async () => {
        const response = await fetch('/api/v1/operations/', {
          signal: AbortSignal.timeout(2_000),
        })
        return response.ok
      }),
      true,
    )
  } finally {
    await fs.writeFile(checkoutContinue, '')
  }
  const deadline = Date.now() + 25_000
  let runs
  do {
    runs = await board.evaluate(async (taskId) => {
      const response = await fetch(`/api/v1/tasks/${taskId}/runs/`, {
        signal: AbortSignal.timeout(3_000),
      })
      return (await response.json()).runs
    }, task.id)
    if (runs.some((run) => !['queued', 'running'].includes(run.state))) break
    await delay(150)
  } while (Date.now() < deadline)
  assert.equal(runs.length, 1)
  assert.equal(
    runs[0].state,
    'succeeded',
    runs[0].error ||
      `Run remained ${runs[0].state} after the checkout was released`,
  )
  return task.title
}

async function checkBrowser(board, title) {
  let onSlowRequest
  const slowRequest = new Promise((resolve) => {
    onSlowRequest = resolve
  })
  const fixture = http.createServer((request, response) => {
    if (request.url === '/slow') {
      onSlowRequest()
      return
    }
    response.writeHead(200, { 'Content-Type': 'text/html' })
    response.end(
      '<title>Desktop Browser fixture</title><h1>Desktop Browser fixture</h1>',
    )
  })
  const port = await listen(fixture)
  try {
    const open = (route) =>
      board.evaluate(
        async ({ title, port, route }) => {
          const tasks = await (await fetch('/api/v1/tasks/')).json()
          const { id } = tasks.find((task) => task.title === title)
          const { csrfToken } = await (await fetch('/api/v1/csrf/')).json()
          const response = await fetch(`/api/v1/tasks/${id}/browser/`, {
            method: 'POST',
            headers: {
              'X-CSRFToken': csrfToken,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ url: `http://127.0.0.1:${port}${route}` }),
            signal: AbortSignal.timeout(28_000),
          })
          return { status: response.status, body: await response.json() }
        },
        { title, port, route },
      )
    const slow = open('/slow')
    try {
      await Promise.race([
        slowRequest,
        slow.then(() =>
          assert.fail('Browser failed before contacting the slow fixture'),
        ),
      ])
      const healthy = await board.evaluate(async () => {
        const response = await fetch('/api/v1/operations/', {
          signal: AbortSignal.timeout(2_000),
        })
        return response.ok
      })
      assert.equal(healthy, true)
    } finally {
      assert.ok((await slow).status >= 400)
    }
    const result = await open('/')
    assert.equal(result.status, 201, result.body.detail)
    assert.equal(result.body.title, 'Desktop Browser fixture')
  } finally {
    await close(fixture)
  }
}

async function smoke() {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'torchbearer-desktop-'),
  )
  const dataDir = path.join(directory, 'data')
  const executable = process.argv[2]
  const repository = path.join(directory, 'repository')
  await fs.mkdir(repository)
  const git = (...args) =>
    execFileSync('git', args, { cwd: repository, windowsHide: true })
  git('init', '-b', 'main')
  await fs.writeFile(path.join(repository, 'README.md'), '# Desktop test\n')
  git('add', 'README.md')
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgSign=false',
    '-c',
    `core.hooksPath=${path.join(directory, 'no-hooks')}`,
    'commit',
    '-m',
    'Fixture',
  )
  const checkoutStarted = path.join(directory, 'checkout-started')
  const checkoutContinue = path.join(directory, 'checkout-continue')
  git(
    'config',
    'core.hooksPath',
    path.join(repository, '.git', 'hooks').replaceAll('\\', '/'),
  )
  await fs.writeFile(
    path.join(repository, '.git', 'hooks', 'post-checkout'),
    '#!/bin/sh\n' +
      'touch "$TORCHBEARER_SMOKE_CHECKOUT_STARTED"\n' +
      'for attempt in 1 2 3 4 5 6 7 8 9 10; do\n' +
      '  test ! -f "$TORCHBEARER_SMOKE_CHECKOUT_CONTINUE" || exit 0\n' +
      '  sleep 1\n' +
      'done\nexit 1\n',
    { mode: 0o755 },
  )
  git('update-server-info')
  const gitDirectory = path.join(repository, '.git')
  const cloneServer = http.createServer(async (request, response) => {
    const route = new URL(request.url, 'http://127.0.0.1').pathname
    if (route.startsWith('/repo.git/')) {
      const file = path.join(gitDirectory, route.slice('/repo.git/'.length))
      if (file.startsWith(gitDirectory + path.sep)) {
        const contents = await fs.readFile(file).catch(() => null)
        if (contents) return response.end(contents)
      }
    }
    response.writeHead(404).end()
  })
  const clonePort = await listen(cloneServer)
  const python = executable
    ? path.join(
        path.dirname(path.resolve(executable)),
        process.platform === 'darwin'
          ? '../Resources/runtime/python/bin/python3'
          : 'resources/runtime/python/python.exe',
      )
    : path.join(
        __dirname,
        process.platform === 'win32'
          ? '../.venv/Scripts/python.exe'
          : '../.venv/bin/python',
      )
  const env = {
    ...process.env,
    TORCHBEARER_DATA_DIR: dataDir,
    TORCHBEARER_GITHUB_CLI_ENABLED: '0',
    TORCHBEARER_DISABLE_UPDATE_CHECKS: '1',
    TORCHBEARER_SMOKE_CHECKOUT_STARTED: checkoutStarted.replaceAll('\\', '/'),
    TORCHBEARER_SMOKE_CHECKOUT_CONTINUE: checkoutContinue.replaceAll('\\', '/'),
    // Exercise the HTTPS clone API using a fixture confined to loopback.
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `url.http://127.0.0.1:${clonePort}/repo.git.insteadOf`,
    GIT_CONFIG_VALUE_0: cloneUrl,
    TORCHBEARER_CLAUDE_COMMAND: '[]',
    TORCHBEARER_CODEX_COMMAND: JSON.stringify([
      python,
      path.resolve(__dirname, '../backend/tasks/fixtures/fake_cli.py'),
      'codex',
      'implement',
    ]),
    TORCHBEARER_PI_COMMAND: '[]',
  }
  delete env.ELECTRON_RUN_AS_NODE
  const launch = () =>
    electron.launch({
      executablePath: executable || require('electron'),
      args: [
        ...(executable ? [] : [__dirname]),
        `--user-data-dir=${path.join(directory, 'profile')}`,
      ],
      env,
      timeout: 75_000,
    })
  const title = 'Desktop smoke test task'
  let app
  let origin
  try {
    app = await launch()
    const board = await app.firstWindow({ timeout: 75_000 })
    board.setDefaultTimeout(15_000)
    if (executable) {
      await board
        .getByRole('button', { name: 'App updates', exact: true })
        .click()
      await board.getByRole('button', { name: 'Check for updates' }).waitFor()
      await board.keyboard.press('Escape')
      for (const [phase, label, action] of [
        ['available', 'Update available', 'Download update'],
        ['downloading', 'Downloading update', null],
        ['ready', 'Update ready', 'Restart to install'],
      ]) {
        await app.evaluate(
          ({ BrowserWindow }, state) => {
            BrowserWindow.getAllWindows()[0].webContents.send(
              'torchbearer:update-state',
              state,
            )
          },
          { phase, version: '0.2.1', progress: 64 },
        )
        await board.getByRole('button', { name: label, exact: true }).click()
        if (action)
          await board
            .getByRole('button', { name: action, exact: true })
            .waitFor()
        else
          await board
            .getByRole('progressbar', { name: 'Update download' })
            .waitFor()
        await board.keyboard.press('Escape')
      }
    }
    if (process.platform === 'win32') {
      await board
        .locator('html[data-window-controls="overlay"]')
        .waitFor({ state: 'attached' })
      const chrome = await board.evaluate(() => {
        const overlay = navigator.windowControlsOverlay
        const controls = overlay.getTitlebarAreaRect()
        const header = document
          .querySelector('.app-header')
          .getBoundingClientRect()
        return (
          overlay.visible &&
          controls.height > 0 &&
          controls.height <= header.height
        )
      })
      assert.equal(
        chrome,
        true,
        'Native window controls should fit in the app header',
      )
      assert.equal(
        await app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0].isMenuBarVisible(),
        ),
        false,
      )
    }
    await board.getByRole('button', { name: 'New Task', exact: true }).click()
    const composer = board.getByRole('dialog', {
      name: 'New task',
      exact: true,
    })
    await composer.getByLabel('Title').fill(title)
    await composer
      .getByLabel('Description')
      .fill('Check that a task survives an app restart.')
    await composer.getByRole('button', { name: 'Add to backlog' }).click()
    await board.getByRole('article', { name: title }).waitFor()
    origin = new URL(board.url()).origin
    assert.equal((await fetch(`${origin}/api/v1/health/`)).status, 403)
    const routing = await board.evaluate(async () =>
      (await fetch('/api/v1/routing/')).json(),
    )
    assert.equal(routing.worker.available, true)
    assert.equal(
      routing.agents.find((agent) => agent.id === 'codex').available,
      true,
    )
    const popoutOpened = await board.evaluate(() => {
      const popup = window.open('', '_blank', 'popup,width=400,height=300')
      if (!popup) return false
      popup.document.title = 'Torchbearer Browser'
      popup.close()
      return true
    })
    assert.equal(popoutOpened, true)
    await checkBrowser(board, title)
    await checkClone(board, path.join(directory, 'cloned'))
    const planned = await checkPlanning(
      board,
      repository,
      checkoutStarted,
      checkoutContinue,
    )

    await board.goto(`${origin}/workflows`)
    await board
      .getByRole('heading', { name: 'Workflows', exact: true })
      .waitFor()
    await app.close()
    app = undefined
    await assert.rejects(fetch(`${origin}/api/v1/health/`))

    app = await launch()
    const reopened = await app.firstWindow({ timeout: 75_000 })
    await reopened.getByRole('article', { name: title }).waitFor()
    await reopened.getByRole('article', { name: planned }).waitFor()
    assert.equal(new URL(reopened.url()).origin, origin)
    console.log(
      'Desktop startup, service isolation, clone, Browser recovery, planning, shutdown, and task persistence passed.',
    )
  } catch (error) {
    const log = await fs
      .readFile(path.join(dataDir, 'desktop.log'), 'utf8')
      .catch(() => '')
    if (log) console.error(log)
    throw error
  } finally {
    await app?.close()
    await close(cloneServer)
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5 })
  }
}

smoke().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
