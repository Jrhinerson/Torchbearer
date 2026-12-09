const { execFileSync } = require('node:child_process')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { setTimeout: delay } = require('node:timers/promises')
const { _electron: electron } = require('../frontend/node_modules/playwright')

const root = path.resolve(__dirname, '..')
const python = path.join(
  root,
  '.venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
)

function distribution(samples) {
  const ordered = [...samples].sort((left, right) => left - right)
  const percentile = (fraction) =>
    ordered[Math.ceil(fraction * ordered.length) - 1]
  return { p50: percentile(0.5), p95: percentile(0.95), samples }
}

async function waitForCard(board, title) {
  await board.getByRole('article', { name: title, exact: true }).waitFor()
  await board.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(resolve)),
  )
}

async function sampleTransitions(board, database, fixture, repeat) {
  const update = database.prepare(
    'UPDATE tasks_task SET completed_at = ?, revision = revision + 1 WHERE id = ?',
  )
  const samples = []
  for (let sample = 0; sample < repeat; sample++) {
    const completed = sample % 2 === 0
    const targetGroup = completed ? 'done' : 'needs_you'
    await delay((sample * 791) % 2000)
    await board.evaluate(
      ({ title, targetGroup }) => {
        const column = document.querySelector(`[data-stage="${targetGroup}"]`)
        const count = column.querySelector('.task-count')
        const expected = Number(count.textContent) + 1
        window.performanceTransition = new Promise((resolve) => {
          const observer = new MutationObserver(() => {
            if (Number(count.textContent) !== expected) return
            const cards = column.querySelectorAll('article')
            if (
              ![...cards].some(
                (card) => card.getAttribute('aria-label') === title,
              )
            )
              return
            observer.disconnect()
            requestAnimationFrame(() =>
              requestAnimationFrame(() => resolve(Date.now())),
            )
          })
          observer.observe(column, {
            subtree: true,
            childList: true,
            characterData: true,
          })
        })
      },
      { title: fixture.title, targetGroup },
    )
    update.run(completed ? '2026-01-01 00:00:00' : null, fixture.task)
    const committed = Date.now()
    const painted = await board.evaluate(() =>
      Promise.race([
        window.performanceTransition,
        new Promise((_, reject) =>
          setTimeout(
            () => reject(new Error('Task update did not paint')),
            30000,
          ),
        ),
      ]),
    )
    samples.push(painted - committed)
  }
  return distribution(samples)
}

async function benchmark(size, repeat, executable) {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'torchbearer-perf-'),
  )
  const data = path.join(directory, 'data')
  let app
  let database
  try {
    const fixture = JSON.parse(
      execFileSync(
        python,
        [path.join(root, 'scripts/seed_performance.py'), data, String(size)],
        { encoding: 'utf8' },
      ),
    )
    database = new DatabaseSync(path.join(data, 'torchbearer.sqlite3'))
    database.exec('PRAGMA busy_timeout = 10000')
    const env = {
      ...process.env,
      TORCHBEARER_DATA_DIR: data,
      TORCHBEARER_DEMO: '0',
      TORCHBEARER_DISABLE_UPDATE_CHECKS: '1',
      TORCHBEARER_GITHUB_CLI_ENABLED: '0',
      TORCHBEARER_CODEX_COMMAND: '[]',
      TORCHBEARER_CLAUDE_COMMAND: '[]',
      TORCHBEARER_PI_COMMAND: '[]',
      TORCHBEARER_OPENCODE_COMMAND: '[]',
      TORCHBEARER_ANTIGRAVITY_COMMAND: '[]',
    }
    delete env.ELECTRON_RUN_AS_NODE
    const launched = Date.now()
    app = await electron.launch({
      executablePath: executable || require('electron'),
      args: [
        ...(executable ? [] : [__dirname]),
        `--user-data-dir=${path.join(directory, 'profile')}`,
      ],
      env,
      timeout: 75000,
    })
    const board = await app.firstWindow({ timeout: 75000 })
    board.on('pageerror', (error) => console.error(error))
    await waitForCard(board, fixture.title)
    const coldLaunchMs = Date.now() - launched
    const transitionMs = await sampleTransitions(
      board,
      database,
      fixture,
      repeat,
    )
    const opening = Date.now()
    await board
      .getByRole('button', { name: `Open ${fixture.title}`, exact: true })
      .click()
    try {
      await board
        .getByRole('list', { name: 'Planning conversation' })
        .getByText('Attempt 500', { exact: true })
        .waitFor()
    } catch (error) {
      console.error((await board.locator('main').innerText()).slice(0, 2000))
      throw error
    }
    const workspaceMs = Date.now() - opening
    const transfer = await board.evaluate(() =>
      performance
        .getEntriesByType('resource')
        .filter((entry) => entry.name.includes('/api/v1/'))
        .map(({ name, encodedBodySize }) => ({
          path: new URL(name).pathname,
          bytes: encodedBodySize,
        })),
    )
    const renderer = await app.evaluate(({ app }) =>
      app.getAppMetrics().filter(({ type }) => type === 'Tab'),
    )
    return { size, coldLaunchMs, transitionMs, workspaceMs, transfer, renderer }
  } finally {
    database?.close()
    try {
      await app?.close()
    } finally {
      await fs.rm(directory, { recursive: true, force: true, maxRetries: 5 })
    }
  }
}

async function main() {
  const sizes = (process.env.TORCHBEARER_PERF_SIZES || '40,1000,10000')
    .split(',')
    .map(Number)
  const repeat = Number(process.env.TORCHBEARER_PERF_SAMPLES || '20')
  if (!Number.isInteger(repeat) || repeat <= 0)
    throw new Error('Expected a positive sample count')
  for (const size of sizes)
    console.log(JSON.stringify(await benchmark(size, repeat, process.argv[2])))
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
