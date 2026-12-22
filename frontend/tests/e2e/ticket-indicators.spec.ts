import { operationsFixture } from './fixtures/operations'
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import type {
  Agent,
  Routing,
  RunSummary,
  Task,
} from '../../src/features/tasks/api'

const routing: Routing = {
  agents: [
    { id: 'codex', label: 'Codex', kind: 'frontier', available: true },
    { id: 'claude', label: 'Claude Code', kind: 'frontier', available: true },
    { id: 'pi', label: 'Pi', kind: 'local', available: true },
  ],
  approaches: [],
  worker: { available: true, heartbeat: null, active_run: null },
}

function run(overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    id: 'run-1',
    stage: 'plan',
    agent: 'codex',
    state: 'running',
    sequence: 1,
    error: '',
    cancel_requested: false,
    ...overrides,
  }
}

function task(title: string, overrides: Partial<Task> = {}): Task {
  return {
    id: title.replace(/\W/g, '-'),
    title,
    description: 'Details remain available when expanded.',
    github_repository: '',
    github_issue_number: null,
    work_type: null,
    workflow_snapshot: {
      schema_version: 1,
      key: 'legacy-standard',
      name: 'Legacy engineering workflow',
      definition_version: 1,
      execution_mode: 'legacy',
      result_contract: 1,
      steps: [],
      stage_labels: {},
    },
    project: null,
    repository: null,
    routing_mode: 'frontier',
    frontier_agent: 'codex',
    stage_agents: {
      plan: 'codex',
      integrate: 'codex',
      code_review: 'codex',
    },
    next_stage: 'integrate',
    status: 'plan',
    revision: 0,
    completed_at: null,
    latest_run: run(),
    workspace_mode: 'worktree',
    base_branch: '',
    workspace_path: '',
    branch: '',
    base_commit: '',
    created_at: '2026-11-21T12:00:00Z',
    updated_at: '2026-11-21T12:00:00Z',
    ...overrides,
  }
}

async function seedBoard(page: Page, initialTasks: Task[]) {
  let tasks = initialTasks
  await page.route('**/api/v1/operations/?**', (route) =>
    route.fulfill({ json: operationsFixture(tasks) }),
  )
  await page.route('**/api/v1/routing/', (route) =>
    route.fulfill({ json: routing }),
  )
  await page.route('**/api/v1/repositories/', (route) =>
    route.fulfill({ json: [] }),
  )
  await page.goto('/')
  await expect(page.getByRole('article', { includeHidden: true })).toHaveCount(
    tasks.length,
  )
  await page.evaluate(() => document.fonts.ready)
  return (updated: Task[]) => {
    tasks = updated
  }
}

function cardFor(page: Page, title: string) {
  return page.getByRole('article', { name: title, exact: true })
}

test('shows the responsible agent for each policy, recorded run, and handoff', async ({
  page,
}) => {
  const tasks = [
    task('Codex backlog', { status: 'backlog', latest_run: null }),
    task('Claude backlog', {
      status: 'backlog',
      latest_run: null,
      frontier_agent: 'claude',
      stage_agents: { plan: 'claude', integrate: 'claude' },
    }),
    task('Local backlog', {
      status: 'backlog',
      latest_run: null,
      routing_mode: 'local_only',
      frontier_agent: null,
      stage_agents: { plan: 'pi' },
    }),
    task('Local implementation', {
      routing_mode: 'local_only',
      frontier_agent: null,
      stage_agents: { plan: 'pi', integrate: 'pi', code_review: 'pi' },
      status: 'integrate',
      latest_run: run({ stage: 'integrate', agent: 'pi' }),
    }),
    task('Recorded agent', { latest_run: run({ agent: 'claude' }) }),
    task('Stage handoff', {
      status: 'integrate',
      latest_run: run({ agent: 'claude', state: 'succeeded' }),
    }),
    task('Final review', {
      status: 'final_approval',
      latest_run: run({
        stage: 'code_review',
        agent: 'claude',
        state: 'succeeded',
      }),
    }),
    task('Unassigned agent', {
      status: 'backlog',
      routing_mode: null,
      frontier_agent: null,
      stage_agents: {},
      latest_run: null,
    }),
  ]
  await seedBoard(page, tasks)
  const expected: [string, Agent][] = [
    ['Codex backlog', 'codex'],
    ['Claude backlog', 'claude'],
    ['Local backlog', 'pi'],
    ['Local implementation', 'pi'],
    ['Recorded agent', 'claude'],
    ['Stage handoff', 'codex'],
    ['Final review', 'claude'],
  ]
  for (const [title, agent] of expected) {
    const card = cardFor(page, title)
    const name = routing.agents.find((entry) => entry.id === agent)!.label
    await expect(card.getByRole('img')).toHaveAccessibleName(new RegExp(name))
    const logo = card.locator('.task-agent-logo')
    await expect(logo).toHaveAttribute('data-agent', agent)
    expect(
      await logo.evaluate(
        (element: HTMLImageElement) =>
          element.complete && element.naturalWidth > 0,
      ),
    ).toBe(true)
  }
  const handoff = cardFor(page, 'Stage handoff')
  await expect(handoff.locator('.task-agent-spinner')).toBeHidden()
  const unassigned = cardFor(page, 'Unassigned agent')
  await expect(unassigned.getByRole('img')).toHaveAccessibleName(
    'Agent unassigned · Routing needed',
  )
  await expect(unassigned.locator('.task-agent-logo')).toHaveCount(0)
})

test('switches between queued, running, human input, and completed without reloading', async ({
  page,
}) => {
  await page.clock.install()
  const current = task('Live task', { latest_run: run({ state: 'queued' }) })
  const update = await seedBoard(page, [current])
  const card = cardFor(page, current.title)
  const spinner = card.locator('.task-agent-spinner')
  const logo = card.locator('.task-agent-logo')
  const originalLogo = (await logo.boundingBox())!
  await expect(card.getByRole('img')).toHaveAccessibleName('Codex · Queued')
  await expect(spinner).toBeHidden()

  async function refresh(updated: Task) {
    update([updated])
    const response = page.waitForResponse('**/api/v1/operations/?**')
    await page.clock.runFor(2100)
    await response
  }

  await refresh({ ...current, latest_run: run() })
  await expect(spinner).toBeVisible()
  await expect(spinner).toHaveCSS('animation-duration', '0.9s')
  await expect(card.getByRole('img')).toHaveAccessibleName('Codex · Running')
  expect((await logo.boundingBox())!.x).toBe(originalLogo.x)
  const rotation = await spinner.evaluate((element) => {
    const animation = element.getAnimations()[0]!
    animation.pause()
    animation.currentTime = 0
    const start = getComputedStyle(element).transform
    animation.currentTime = 450
    return { start, halfway: getComputedStyle(element).transform }
  })
  expect(rotation.halfway).not.toBe(rotation.start)

  await refresh({ ...current, latest_run: run({ state: 'succeeded' }) })
  await expect(card.getByRole('img')).toHaveAccessibleName(
    'Codex · Awaiting review',
  )
  await expect(spinner).toBeHidden()
  await expect(card).toHaveAttribute('data-attention', 'waiting')
  await refresh({ ...current, latest_run: run({ sequence: 2 }) })
  await expect(spinner).toBeVisible()
  await expect(card).toHaveAttribute('data-attention', '')
  await refresh({ ...current, latest_run: run({ state: 'blocked' }) })
  await expect(card.getByRole('img')).toHaveAccessibleName(
    'Codex · Blocked — human input needed',
  )
  await expect(spinner).toBeHidden()
  await expect(card).toHaveAttribute('data-attention', 'waiting')

  const final = {
    ...current,
    status: 'final_approval' as const,
    latest_run: run({ stage: 'code_review', state: 'succeeded' }),
  }
  await refresh(final)
  await expect(card.getByRole('img')).toHaveAccessibleName(
    'Codex · Awaiting final approval',
  )
  await expect(card).toHaveAttribute('data-attention', 'waiting')
  await refresh({ ...final, completed_at: '2026-11-21T13:00:00Z' })
  await expect(card.getByRole('img')).toHaveAccessibleName('Codex · Approved')
  await expect(spinner).toBeHidden()
  await expect(card).toHaveAttribute('data-attention', '')
})

test('keeps inactive and unsuccessful attempts still', async ({ page }) => {
  const tasks = (['queued', 'failed', 'cancelled', 'interrupted'] as const).map(
    (state) => task(state, { latest_run: run({ state }) }),
  )
  tasks.push(task('No attempt', { latest_run: null }))
  await seedBoard(page, tasks)
  for (const item of tasks) {
    const card = cardFor(page, item.title)
    await expect(card.locator('.task-agent-spinner')).toBeHidden()
  }
})

for (const theme of ['dark', 'light'] as const) {
  for (const width of [1440, 320]) {
    test(`aligns ticket indicators with long titles at ${width}px in ${theme}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 900 })
      const long = task(
        'ImplementSupercalifragilisticexpialidociousRoutingAndReview',
        {
          latest_run: run({ state: 'succeeded' }),
          github_repository: 'octo/SupercalifragilisticexpialidociousProject',
          github_issue_number: 42,
        },
      )
      const running = task('Running task')
      await seedBoard(page, [running, long])
      await expect(
        cardFor(page, long.title).locator('.tile-project'),
      ).toHaveText(long.github_repository)
      await expect(
        cardFor(page, long.title).getByRole('link', {
          name: `${long.github_repository}#42`,
        }),
      ).toHaveAttribute(
        'href',
        `https://github.com/${long.github_repository}/issues/42`,
      )
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value
      }, theme)

      for (const size of ['100%', '200%']) {
        await page.evaluate((value) => {
          document.documentElement.style.fontSize = value
        }, size)
        for (const item of [running, long]) {
          if (width === 320)
            await page
              .getByRole('button', {
                name: item === running ? /^Active/ : /^Needs you/,
              })
              .click()
          const card = cardFor(page, item.title)
          await card.scrollIntoViewIfNeeded()
          const fits = await card.evaluate(
            (element) => element.scrollWidth <= element.clientWidth,
          )
          expect(fits).toBe(true)
          const box = (await card.boundingBox())!
          expect(box.width).toBeGreaterThanOrEqual(44)
          expect(box.height).toBeGreaterThanOrEqual(44)
        }
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
        ).toBe(true)
      }

      await page.evaluate(() => {
        document.documentElement.style.fontSize = ''
      })
      if (width === 320)
        await page.getByRole('button', { name: /^Active/ }).click()
      const runningCard = cardFor(page, running.title)
      await runningCard.scrollIntoViewIfNeeded()
      await expect(runningCard.locator('.task-agent-logo')).toHaveCSS(
        'filter',
        theme === 'dark' ? 'brightness(0) invert(1)' : 'brightness(0)',
      )
      if (width === 320)
        await page.getByRole('button', { name: /^Needs you/ }).click()
      await expect(cardFor(page, long.title)).toHaveAttribute(
        'data-attention',
        'waiting',
      )
      await page.screenshot({
        path: testInfo.outputPath(`ticket-indicators-${theme}-${width}.png`),
        fullPage: true,
      })
    })
  }
}

test('replaces motion with steady indicators when reduced motion is requested', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const running = task('Running with reduced motion')
  const waiting = task('Waiting with reduced motion', {
    latest_run: run({ state: 'succeeded' }),
  })
  await seedBoard(page, [running, waiting])
  const runningCard = cardFor(page, running.title)
  const waitingCard = cardFor(page, waiting.title)
  await expect(runningCard.locator('.task-agent-spinner')).toBeVisible()
  await expect(runningCard.locator('.task-agent-spinner')).toHaveCSS(
    'animation-name',
    'none',
  )
  await expect(runningCard.getByRole('img')).toHaveAccessibleName(
    'Codex · Running',
  )
  await expect(waitingCard.locator('.task-agent-spinner')).toBeHidden()
  await expect(waitingCard).toHaveAttribute('data-attention', 'waiting')
  await expect(waitingCard.getByRole('img')).toHaveAccessibleName(
    'Codex · Awaiting review',
  )
})
