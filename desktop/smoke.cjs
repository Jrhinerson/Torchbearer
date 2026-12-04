const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('../frontend/node_modules/playwright')

async function checkBrowser(board, title) {
  const fixture = http.createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html' })
    response.end(
      '<title>Desktop Browser fixture</title><h1>Desktop Browser fixture</h1>',
    )
  })
  await new Promise((resolve, reject) => {
    fixture.once('error', reject)
    fixture.listen(0, '127.0.0.1', resolve)
  })
  try {
    const result = await board.evaluate(
      async ({ title, port }) => {
        const tasks = await (await fetch('/api/v1/tasks/')).json()
        const { id } = tasks.find((task) => task.title === title)
        const { csrfToken } = await (await fetch('/api/v1/csrf/')).json()
        const response = await fetch(`/api/v1/tasks/${id}/browser/`, {
          method: 'POST',
          headers: {
            'X-CSRFToken': csrfToken,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ url: `http://127.0.0.1:${port}` }),
        })
        return { status: response.status, body: await response.json() }
      },
      { title, port: fixture.address().port },
    )
    assert.equal(result.status, 201, result.body.detail)
    assert.equal(result.body.title, 'Desktop Browser fixture')
  } finally {
    await new Promise((resolve) => fixture.close(resolve))
  }
}

async function smoke() {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'torchbearer-desktop-'),
  )
  const dataDir = path.join(directory, 'data')
  const executable = process.argv[2]
  const env = {
    ...process.env,
    TORCHBEARER_DATA_DIR: dataDir,
    TORCHBEARER_GITHUB_CLI_ENABLED: '0',
    TORCHBEARER_DISABLE_UPDATE_CHECKS: '1',
    TORCHBEARER_CLAUDE_COMMAND: '[]',
    TORCHBEARER_CODEX_COMMAND: '[]',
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
    const popoutOpened = await board.evaluate(() => {
      const popup = window.open('', '_blank', 'popup,width=400,height=300')
      if (!popup) return false
      popup.document.title = 'Torchbearer Browser'
      popup.close()
      return true
    })
    assert.equal(popoutOpened, true)
    await checkBrowser(board, title)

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
    assert.equal(new URL(reopened.url()).origin, origin)
    console.log(
      'Desktop startup, service isolation, navigation, Browser, shutdown, and task persistence passed.',
    )
  } catch (error) {
    const log = await fs
      .readFile(path.join(dataDir, 'desktop.log'), 'utf8')
      .catch(() => '')
    if (log) console.error(log)
    throw error
  } finally {
    await app?.close()
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5 })
  }
}

smoke().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
