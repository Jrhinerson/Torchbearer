import { operationsFixture } from './fixtures/operations'
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

const timestamp = '2026-11-22T12:00:00Z'
const run = {
  id: 'a23857dd-a101-402c-a570-2bc14c3ad44d',
  stage: 'plan',
  agent: 'codex',
  state: 'blocked',
  sequence: 1,
  error: 'Let’s shape the plan',
  cancel_requested: false,
  result: {
    outcome: 'blocked',
    summary: 'Let’s shape the plan',
    details: [
      '## Agreed behavior',
      '- **Keep the current filters.**',
      '- Add an empty state in `FolderSearch.tsx`.',
      'Read the [reference](https://example.com/docs).',
      '```typescript\nconst longExample = "' + 'example'.repeat(55) + '"\n```',
      '| Area | Decision |\n| --- | --- |\n| Frontend | Show an empty state |',
      '![Reference image](https://example.com/pixel.png)',
      '<script>window.untrustedPlanningReply = true</script>',
      '[Unsafe link](javascript:alert(1))',
      ...Array.from(
        { length: 14 },
        (_, index) =>
          `### Planning note ${index + 1}\n\nDiscuss the behavior before approving implementation.`,
      ),
    ].join('\n\n'),
    tests: [],
  },
  log: 'Captured planning output',
  feedback: '',
  cli_version: 'Fixture CLI',
  review_fingerprint: '',
  created_at: timestamp,
  started_at: timestamp,
  finished_at: timestamp,
}
const task = {
  id: '491ad097-54fa-4ab9-8348-12f63f8901df',
  title: 'Refine folder search',
  description: 'Discuss the **empty state** and filters.',
  project: {
    id: '6fd2f762-b7d4-4e3c-aa44-b5fd410edfd6',
    name: 'Torchbearer',
    path: 'C:/fixtures/torchbearer',
    archived: false,
    created_at: timestamp,
    updated_at: timestamp,
  },
  repository: null,
  routing_mode: 'frontier',
  frontier_agent: 'codex',
  stage_agents: {
    plan: 'codex',
    integrate: 'codex',
    refine: 'codex',
    retro: 'codex',
    code_review: 'codex',
  },
  next_stage: 'integrate',
  status: 'plan',
  revision: 2,
  completed_at: null,
  latest_run: run,
  workspace_mode: 'worktree',
  workspace_path: '',
  branch: 'torchbearer/refine-folder-search',
  base_commit: '',
  created_at: timestamp,
  updated_at: timestamp,
}

async function openPlanning(
  page: Page,
  theme: string,
  status = 'plan',
  completed = false,
  additionalDetails: () => string = () => '',
  failed = false,
) {
  const stages =
    status === 'backlog'
      ? ['refine']
      : ['plan', 'integrate', 'code_review', 'retro']
  const count =
    status === 'final_approval'
      ? 3
      : status === 'backlog'
        ? 1
        : stages.indexOf(status) + 1
  const attempts = stages.slice(0, count).map((stage, index) => ({
    ...run,
    id: run.id.slice(0, -1) + String(index + 1),
    stage,
    sequence: index + 1,
    state: failed ? 'failed' : status === 'plan' ? 'blocked' : 'succeeded',
    review_fingerprint: 'snapshot',
    result: {
      ...run.result,
      details:
        status === 'backlog'
          ? 'Before we plan the change:\n\n1. Should an empty search preserve the current filters?\n2. Should clearing the query restore the full folder list?'
          : status === 'retro'
            ? '## What went well\n\nThe agreed filters and keyboard behavior stayed intact.\n\n## Next time\n\nCapture the empty-state acceptance criteria before starting implementation.'
            : run.result.details,
      outcome: status === 'plan' ? 'blocked' : 'complete',
      summary: status === 'plan' ? run.result.summary : `${stage} result`,
      tests:
        stage === 'integrate'
          ? [
              {
                command: 'python -m pytest',
                outcome: 'pass',
                details: 'All relevant checks passed.',
              },
            ]
          : [],
    },
  }))
  let currentTask = {
    ...task,
    status: status === 'retro' ? 'final_approval' : status,
    latest_run: attempts.at(-1),
    completed_at: completed ? timestamp : null,
    workspace_path: 'C:/fixtures/task-workspace',
    chat_settings: {} as Record<string, Record<string, string>>,
  }
  await page.route(`**/api/v1/tasks/${task.id}/`, async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback()
    const body = route.request().postDataJSON()
    currentTask = {
      ...currentTask,
      revision: currentTask.revision + 1,
      chat_settings: {
        ...currentTask.chat_settings,
        [body.chat_stage]: body.chat_settings,
      },
      stage_agents: {
        ...currentTask.stage_agents,
        [body.chat_stage]: body.chat_settings.agent ?? 'codex',
      },
    }
    await route.fulfill({ json: currentTask })
  })
  await page.route(`**/api/v1/tasks/${task.id}/actions/`, async (route) => {
    const body = route.request().postDataJSON()
    const stage = body.action === 'send_back' ? 'plan' : attempts.at(-1)!.stage
    const preferences = currentTask.chat_settings[stage] ?? {}
    const nextRun = {
      ...attempts.at(-1)!,
      id: 'new-attempt',
      sequence: attempts.length + 1,
      agent: preferences.agent ?? 'codex',
      state: 'queued',
      feedback: body.feedback,
      execution_settings: { ...preferences, effective_sandbox: 'read-only' },
    }
    attempts.push(nextRun)
    currentTask = {
      ...currentTask,
      revision: currentTask.revision + 1,
      latest_run: nextRun,
    }
    await route.fulfill({ json: currentTask })
  })
  await page.route('**/api/v1/operations/?**', (route) =>
    route.fulfill({ json: operationsFixture([currentTask]) }),
  )
  await page.route(`**/api/v1/tasks/${task.id}/flow/`, (route) =>
    route.fulfill({
      json: {
        task: operationsFixture([currentTask]).tasks[0],
        task_id: task.id,
        revision: currentTask.revision,
        latest_run_id: attempts.at(-1)?.id,
        runs: [...attempts].reverse().map((attempt) => ({
          ...attempt,
          result: {
            ...attempt.result,
            details: attempt.result.details + additionalDetails(),
          },
        })),
        decisions: [],
        nodes: [],
        edges: [],
        operations: operationsFixture([currentTask]).tasks[0].operations,
      },
    }),
  )
  await page.route(`**/api/v1/tasks/${task.id}/workspace/**`, (route) =>
    route.fulfill({
      json: {
        fingerprint: 'snapshot',
      },
    }),
  )
  await page.goto('/')
  await page.evaluate((value) => {
    document.documentElement.dataset.theme = value
  }, theme)
  await expect(page.locator('html')).toHaveCSS('color-scheme', theme)
  const column = page.getByRole('button', {
    name: completed ? /^Done/ : /^Needs you/,
  })
  if ((page.viewportSize()?.width ?? 0) <= 760) await column.click()
  await page
    .getByRole('link', { name: `Open ${task.title}`, exact: true })
    .click()
  const workspace = page.getByRole('region', { name: task.title, exact: true })
  await expect(workspace).toBeVisible()
  await workspace
    .getByRole('tab', { name: 'Conversation', exact: true })
    .click()
  return workspace
}

test('keeps settled attempts when a refresh only sends the latest reply', async ({
  page,
}) => {
  const earlier = {
    ...run,
    id: 'earlier-attempt',
    result: { summary: 'Earlier reply' },
  }
  const latest = { ...run, sequence: 2, result: { summary: 'Latest reply' } }
  const current = operationsFixture([{ ...task, latest_run: latest }]).tasks[0]
  await page.route(`**/api/v1/tasks/${task.id}/flow/`, (route) => {
    const reused =
      route.request().headers()['x-torchbearer-history-token'] === 'settled'
    return route.fulfill({
      json: {
        task: current,
        task_id: current.id,
        revision: current.revision,
        latest_run_id: latest.id,
        actions: [],
        decisions: [],
        edges: [],
        nodes: [],
        operations: current.operations,
        history_token: 'settled',
        history_unchanged: reused,
        runs: reused
          ? [{ ...latest, result: { summary: 'Updated latest reply' } }]
          : [latest, earlier],
      },
    })
  })
  await page.goto(`/tasks/${task.id}/workspace/`)
  await page.getByRole('tab', { name: 'Conversation', exact: true }).click()
  const thread = page.getByRole('list', { name: 'Planning conversation' })
  await expect(thread.getByText('Earlier reply', { exact: true })).toBeVisible()
  await expect(
    thread.getByText('Updated latest reply', { exact: true }),
  ).toBeVisible()
  await expect(thread.getByText('Earlier reply', { exact: true })).toBeVisible()
})

test('copies original message Markdown and code, with accessible failure feedback', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          if (document.documentElement.dataset.failCopy)
            throw new Error('Clipboard unavailable')
          document.documentElement.dataset.copiedText = text
        },
      },
    })
  })
  const workspace = await openPlanning(page, 'dark')
  const reply = workspace.locator('.workflow-run')
  const copyMessage = reply.getByRole('button', {
    name: 'Copy message',
    exact: true,
  })
  await copyMessage.focus()
  await copyMessage.press('Enter')
  await expect(page.locator('html')).toHaveAttribute(
    'data-copied-text',
    `${run.result.summary}\n\n${run.result.details}`,
  )
  await expect(
    reply.locator('.message-actions .message-copy-feedback'),
  ).toHaveText('Copied')
  const code = reply.getByRole('button', { name: 'Copy code' })
  await code.click()
  await expect(page.locator('html')).toHaveAttribute(
    'data-copied-text',
    'const longExample = "' + 'example'.repeat(55) + '"',
  )
  await page.evaluate(() => {
    document.documentElement.dataset.failCopy = 'true'
  })
  await copyMessage.click()
  await expect(
    reply.locator('.message-actions .message-copy-feedback'),
  ).toHaveText('Could not copy. Select the text to copy it.')
  await expect(
    reply.getByRole('heading', { name: 'Agreed behavior' }),
  ).toHaveCount(1)
  await page.evaluate(() => {
    delete document.documentElement.dataset.failCopy
  })
  const copyPrompt = workspace
    .locator('.planning-message-user')
    .getByRole('button', { name: 'Copy message' })
  await copyPrompt.focus()
  await copyPrompt.press('Enter')
  await expect(page.locator('html')).toHaveAttribute(
    'data-copied-text',
    `${task.title}\n\n${task.description}`,
  )
})

test('preserves the reading position across replies and follows new content after jumping to latest', async ({
  page,
}) => {
  let extra = ''
  const workspace = await openPlanning(page, 'dark', 'plan', false, () => extra)
  const thread = workspace.getByRole('list', { name: 'Planning conversation' })
  await thread.evaluate((element) => {
    element.scrollTop = 120
  })
  await expect(
    workspace.getByRole('button', { name: 'Jump to latest' }),
  ).toBeVisible()
  const position = await thread.evaluate((element) => element.scrollTop)
  extra = '\n\n## Added context\n\n' + 'A new detail for review.\n\n'.repeat(20)
  await expect(
    thread.getByRole('heading', { name: 'Added context' }),
  ).toHaveCount(1)
  await expect
    .poll(() => thread.evaluate((element) => element.scrollTop))
    .toBe(position)
  await workspace.getByRole('button', { name: 'Jump to latest' }).click()
  extra +=
    '\n\n## Latest context\n\n' + 'Keep following the reply.\n\n'.repeat(10)
  await expect(
    thread.getByRole('heading', { name: 'Latest context' }),
  ).toHaveCount(1)
  await expect
    .poll(() =>
      thread.evaluate(
        (element) =>
          element.scrollHeight - element.clientHeight - element.scrollTop,
      ),
    )
    .toBeLessThan(2)
  await thread.getByText('Reply diagnostics', { exact: true }).click()
  await expect(
    thread.getByText('Captured planning output', { exact: true }),
  ).toBeInViewport()
  await expect
    .poll(() =>
      thread.evaluate(
        (element) =>
          element.scrollHeight - element.clientHeight - element.scrollTop,
      ),
    )
    .toBeLessThan(2)
})

for (const status of ['backlog', 'retro']) {
  for (const width of [1280, 320]) {
    test(`${status} uses the shared agent chat at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 850 })
      const workspace = await openPlanning(
        page,
        width === 320 ? 'light' : 'dark',
        status,
        status === 'retro',
      )
      if (width === 320) {
        await expect(
          page.getByRole('navigation', { name: 'Main navigation' }),
        ).toBeHidden()
        await expect(
          workspace.getByRole('button', { name: 'Back to Board' }),
        ).toBeInViewport()
        expect(
          (await workspace.locator('.workspace-heading').boundingBox())!.height,
        ).toBeLessThan(210)
        await expect(
          workspace.getByRole('button', { name: 'Browser', exact: true }),
        ).toBeVisible()
      }
      const label =
        status === 'backlog'
          ? 'Refinement answers or instructions'
          : 'Retrospective focus or feedback'
      await expect(workspace.getByLabel(label)).toBeInViewport()
      await expect(
        workspace.locator(
          '.planning-composer .chat-model-trigger .task-agent-logo',
        ),
      ).toHaveAttribute('data-agent', 'codex')
      const reply = workspace.locator('.workflow-run').last()
      await expect(reply.locator('.workflow-run-meta')).toContainText(
        status === 'backlog' ? 'Refinement' : 'Retrospective',
      )
      const copy = reply.getByRole('button', {
        name: 'Copy message',
        exact: true,
      })
      await copy.focus()
      await expect(reply.locator('.message-actions')).toHaveCSS('opacity', '1')
      await expect(reply.locator('.message-actions time')).toHaveAttribute(
        'datetime',
        timestamp,
      )
      await expect(workspace.getByLabel(label)).toBeInViewport()
      expect(
        await workspace.evaluate(
          (element) => element.scrollWidth > element.clientWidth,
        ),
      ).toBe(false)
      await page.screenshot({
        path: `../test-results/agent-chat-${status}-${width}.png`,
      })
    })
  }
}

for (const width of [1280, 390, 320]) {
  for (const theme of ['dark', 'light']) {
    test(`T3 chat layout keeps the composer anchored at ${width}px in ${theme} theme`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 850 })
      const imageRequests: string[] = []
      const pageErrors: string[] = []
      page.on('pageerror', (error) => pageErrors.push(error.message))
      page.on('request', (request) => {
        if (request.url().includes('example.com/pixel'))
          imageRequests.push(request.url())
      })
      const workspace = await openPlanning(page, theme)
      const thread = workspace.getByRole('list', {
        name: 'Planning conversation',
      })
      const message = workspace.getByLabel('Message your planning agent')
      const send = workspace.getByRole('button', {
        name: 'Send message',
        exact: true,
      })
      const context = workspace.locator('.planning-workspace-context')
      await expect(context).toContainText('Worktree')
      await expect(context).toContainText(task.branch)
      const model = workspace.getByRole('button', {
        name: /^Model and thinking:/,
      })
      const contextBounds = (await context.boundingBox())!
      const messageBounds = (await message.boundingBox())!
      const modelBounds = (await model.boundingBox())!
      const sendBounds = (await send.boundingBox())!
      expect(contextBounds.y).toBeLessThan(messageBounds.y)
      expect(modelBounds.y).toBe(sendBounds.y)
      expect(modelBounds.x + modelBounds.width).toBeLessThanOrEqual(
        sendBounds.x,
      )
      await expect(
        thread.getByRole('heading', { name: 'Agreed behavior' }),
      ).toHaveCount(1)
      await expect(thread.locator('.workflow-run strong')).toHaveText(
        'Keep the current filters.',
      )
      await expect(thread.locator('.planning-user-bubble strong')).toHaveText(
        'empty state',
      )
      await expect(thread.locator('pre code')).toContainText(
        'const longExample',
      )
      await expect(thread.getByRole('table')).toHaveCount(1)
      await expect(
        thread.getByRole('link', { name: 'reference', exact: true }),
      ).toHaveAttribute('target', '_blank')
      await expect(
        thread
          .locator('.planning-markdown')
          .locator('script, img, a[href^="javascript:"]'),
      ).toHaveCount(0)
      expect(imageRequests).toEqual([])
      const initialComposer = await workspace
        .locator('.planning-composer')
        .boundingBox()
      expect(initialComposer).not.toBeNull()
      await thread.evaluate((element) => {
        element.scrollTop = 0
      })
      await expect(
        workspace.getByRole('button', { name: 'Jump to latest' }),
      ).toBeVisible()
      const scrolledComposer = await workspace
        .locator('.planning-composer')
        .boundingBox()
      expect(Math.abs(scrolledComposer!.y - initialComposer!.y)).toBeLessThan(2)
      await workspace.getByRole('button', { name: 'Jump to latest' }).click()
      await expect(
        workspace.getByRole('button', { name: 'Jump to latest' }),
      ).toHaveCount(0)
      const initialHeight = await message.evaluate(
        (element) => element.clientHeight,
      )
      expect(initialHeight).toBeLessThan(100)
      await message.fill(
        Array.from(
          { length: 12 },
          () => 'Discuss another planning detail.',
        ).join('\n'),
      )
      const expandedHeight = await message.evaluate(
        (element) => element.clientHeight,
      )
      expect(expandedHeight).toBeGreaterThan(initialHeight)
      expect(expandedHeight).toBeLessThanOrEqual(188)
      await expect(send).toBeInViewport()
      await message.fill('One question.')
      await expect
        .poll(() => message.evaluate((element) => element.clientHeight))
        .toBe(initialHeight)
      await expect(send).toBeEnabled()
      const bounds = await workspace.boundingBox()
      expect(bounds!.x).toBeGreaterThanOrEqual(0)
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width)
      expect(
        await workspace.evaluate(
          (element) => element.scrollWidth > element.clientWidth,
        ),
      ).toBe(false)
      if (width === 1280) {
        await message.fill(
          'Refine the project picker and keep the keyboard controls accessible. '.repeat(
            3,
          ),
        )
        const wideHeight = await message.evaluate(
          (element) => element.clientHeight,
        )
        await page.setViewportSize({ width: 320, height: 850 })
        await expect
          .poll(() => message.evaluate((element) => element.clientHeight))
          .toBeGreaterThan(wideHeight)
        await expect(send).toBeInViewport()
      }
      await workspace.getByRole('button', { name: 'Back to Board' }).click()
      await expect(
        page.getByRole('link', { name: `Open ${task.title}`, exact: true }),
      ).toBeFocused()
      expect(pageErrors).toEqual([])
    })
  }
}

const reviewStages = [
  {
    status: 'integrate',
    count: 2,
    approve: 'Approve & start review',
  },
  {
    status: 'code_review',
    count: 3,
    approve: 'Approve code review & continue',
  },
  { status: 'final_approval', count: 3, approve: 'Give final approval' },
]

for (const stage of reviewStages) {
  for (const width of [1280, 320]) {
    test(`${stage.status} uses the shared conversation at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 850 })
      const workspace = await openPlanning(
        page,
        width === 320 ? 'light' : 'dark',
        stage.status,
      )
      const thread = workspace.getByRole('list', { name: 'Task conversation' })
      const composer = workspace.locator('.planning-composer')
      await expect(workspace.locator('.workflow-run')).toHaveCount(stage.count)
      await expect(
        workspace.locator('[data-current-run="true"]'),
      ).toContainText(
        `${stage.status === 'final_approval' ? 'code_review' : stage.status} result`,
      )
      if (width === 320)
        await workspace
          .getByRole('button', { name: /^Review decision/ })
          .click()
      await expect(
        page.getByRole('button', { name: stage.approve, exact: true }),
      ).toBeEnabled()
      if (width === 320)
        await page.getByRole('button', { name: 'Close decision' }).click()
      await expect(composer).toBeInViewport()
      if (width === 1280 && stage.status === 'integrate') {
        const inspector = workspace.getByRole('complementary', {
          name: 'Task details and actions',
        })
        await expect(
          inspector.getByRole('region', { name: 'Validation evidence' }),
        ).toHaveCount(0)
      }
      if (stage.count >= 2) {
        await expect(thread.locator('.workflow-test-report')).toContainText(
          'Passed',
        )
        await expect(thread.locator('.workflow-test-report')).toContainText(
          'python -m pytest',
        )
      }
      const before = await composer.boundingBox()
      await thread.evaluate((element) => {
        element.scrollTop = 0
      })
      await expect(
        workspace.getByRole('button', { name: 'Jump to latest' }),
      ).toBeVisible()
      const after = await composer.boundingBox()
      expect(Math.abs(before!.y - after!.y)).toBeLessThan(2)
      await workspace.getByRole('button', { name: 'Jump to latest' }).click()
      await expect(workspace.getByLabel('Run history')).toHaveCount(0)
      await workspace
        .getByLabel('Revision or rework instructions')
        .fill('Please refine this result.')
      if (stage.status === 'final_approval') {
        await expect(
          workspace.getByRole('button', {
            name: 'Send back to Integrate',
            exact: true,
          }),
        ).toBeEnabled()
        await expect(
          workspace.getByText('Sending returns the task to Integrate', {
            exact: false,
          }),
        ).toBeVisible()
      } else {
        await expect(
          workspace.getByRole('button', {
            name: 'Request revision',
            exact: true,
          }),
        ).toBeEnabled()
        await workspace.getByLabel('Message action').selectOption('send_back')
        await expect(
          workspace.getByRole('button', {
            name:
              stage.status === 'integrate'
                ? 'Send back to Plan'
                : 'Send back to Integrate',
            exact: true,
          }),
        ).toBeEnabled()
      }
      await expect(composer).toBeInViewport()
      expect(
        await workspace.evaluate(
          (element) => element.scrollWidth > element.clientWidth,
        ),
      ).toBe(false)
      const bounds = await workspace.boundingBox()
      expect(bounds!.x).toBeGreaterThanOrEqual(0)
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width)
    })
  }
}

for (const width of [1280, 320]) {
  test(`completed tasks preserve a read-only conversation at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 850 })
    const workspace = await openPlanning(page, 'dark', 'final_approval', true)
    await expect(workspace.locator('.workflow-run')).toHaveCount(3)
    await expect(workspace.locator('.workflow-completed')).toBeVisible()
    await expect(workspace.getByRole('textbox')).toHaveCount(0)
    await expect(
      workspace.getByRole('button', { name: 'Give final approval' }),
    ).toHaveCount(0)
    await expect(
      workspace.getByRole('button', { name: 'Request revision' }),
    ).toHaveCount(0)
    await workspace.getByRole('button', { name: 'Back to Board' }).click()
    await expect(
      page.getByRole('link', { name: `Open ${task.title}`, exact: true }),
    ).toBeFocused()
  })
}

test.describe('agent chat settings', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/v1/routing/', (route) =>
      route.fulfill({
        json: {
          agents: [
            {
              id: 'codex',
              label: 'Codex',
              available: true,
              kind: 'frontier',
              models: [
                {
                  id: '',
                  label: 'Provider default',
                  thinking_levels: [],
                  speeds: ['default'],
                },
                {
                  id: 'example-sol',
                  label: 'Example Sol',
                  thinking_levels: ['low', 'high', 'ultra'],
                  speeds: ['default', 'standard', 'fast'],
                },
              ],
            },
            {
              id: 'claude',
              label: 'Claude Code',
              available: true,
              kind: 'frontier',
              models: [
                {
                  id: 'sonnet',
                  label: 'Sonnet',
                  thinking_levels: ['low', 'high'],
                  speeds: ['default'],
                },
              ],
            },
            {
              id: 'pi',
              label: 'Pi',
              available: false,
              kind: 'local',
              models: [
                {
                  id: '',
                  label: 'Provider default',
                  thinking_levels: [],
                  speeds: ['default'],
                },
              ],
            },
          ],
          approaches: [],
          worker: { available: true, heartbeat: null, active_run: null },
        },
      }),
    )
  })

  test('saves model, thinking, speed and sandbox and restores them on reopening', async ({
    page,
  }) => {
    let workspace = await openPlanning(page, 'dark')
    const trigger = workspace.getByRole('button', {
      name: /^Model and thinking:/,
    })
    await trigger.focus()
    await trigger.press('Enter')
    const picker = page.getByRole('dialog', { name: 'Agent chat settings' })
    await expect(picker.getByLabel('Search models')).toBeFocused()
    await picker.getByLabel('Search models').fill('example')
    await picker
      .getByRole('button', { name: 'Example Sol', exact: true })
      .click()
    await expect(
      picker.getByRole('button', { name: 'Example Sol', exact: true }),
    ).toBeEnabled()
    await picker.getByRole('radio', { name: 'High', exact: true }).check()
    await expect(
      picker.getByRole('radio', { name: 'High', exact: true }),
    ).toBeEnabled()
    await picker.getByLabel('Thinking speed').selectOption('fast')
    await expect(picker.getByLabel('Thinking speed')).toBeEnabled()
    await picker
      .getByLabel('Sandbox', { exact: true })
      .selectOption('read-only')
    await expect(picker.getByLabel('Sandbox', { exact: true })).toBeEnabled()
    await page.keyboard.press('Escape')
    await expect(picker).not.toBeVisible()
    await expect(trigger).toBeEnabled()
    await workspace.getByRole('button', { name: 'Back to Board' }).click()
    await page
      .getByRole('link', { name: `Open ${task.title}`, exact: true })
      .click()
    workspace = page.getByRole('region', { name: task.title, exact: true })
    await workspace.getByRole('tab', { name: 'Conversation' }).click()
    await expect(
      workspace.getByRole('button', { name: /^Model and thinking:/ }),
    ).toContainText('Example Sol')
    await workspace
      .getByRole('button', { name: /^Model and thinking:/ })
      .click()
    await expect(picker.getByLabel('Thinking speed')).toHaveValue('fast')
    await expect(picker.getByLabel('Sandbox', { exact: true })).toHaveValue(
      'read-only',
    )
    await expect(
      picker.getByRole('radio', { name: 'High', exact: true }),
    ).toBeChecked()
    await picker.getByLabel('Search models').fill('sonnet')
    await picker.getByRole('button', { name: 'Sonnet', exact: true }).click()
    await expect(
      picker.getByRole('radio', { name: 'Default', exact: true }),
    ).toBeChecked()
    await expect(picker.getByLabel('Thinking speed')).toHaveValue('default')
    await expect(picker.getByLabel('Thinking speed')).toBeDisabled()
  })

  test('keeps prior settings and the draft when a save fails', async ({
    page,
  }) => {
    const workspace = await openPlanning(page, 'light')
    await workspace.getByRole('textbox').fill('Keep this draft')
    await page.route(`**/api/v1/tasks/${task.id}/`, (route) =>
      route.fulfill({
        status: 409,
        json: { detail: 'The task changed. Refresh and review it again.' },
      }),
    )
    await workspace
      .getByRole('button', { name: /^Model and thinking:/ })
      .click()
    const picker = page.getByRole('dialog', { name: 'Agent chat settings' })
    await expect(
      picker.getByRole('region', { name: 'Pi models' }).getByRole('button'),
    ).toBeDisabled()
    await expect(
      picker
        .getByLabel('Sandbox', { exact: true })
        .locator('option[value="workspace-write"]'),
    ).toBeDisabled()
    await picker
      .getByRole('button', { name: 'Example Sol', exact: true })
      .click()
    await page.keyboard.press('Escape')
    await expect(workspace.getByRole('alert')).toContainText('The task changed')
    await expect(
      workspace.getByRole('button', { name: /^Model and thinking:/ }),
    ).toContainText('Default')
    await expect(workspace.getByRole('textbox')).toHaveValue('Keep this draft')
  })

  for (const action of ['send', 'retry']) {
    test(`${action} uses saved settings and locks controls while queued`, async ({
      page,
    }) => {
      const workspace = await openPlanning(
        page,
        'dark',
        'plan',
        false,
        () => '',
        action === 'retry',
      )
      await workspace
        .getByRole('button', { name: /^Model and thinking:/ })
        .click()
      const picker = page.getByRole('dialog', { name: 'Agent chat settings' })
      await picker
        .getByRole('button', { name: 'Example Sol', exact: true })
        .click()
      await expect(
        picker.getByRole('radio', { name: 'High', exact: true }),
      ).toBeEnabled()
      await picker.getByRole('radio', { name: 'High', exact: true }).check()
      await expect(
        picker.getByRole('radio', { name: 'High', exact: true }),
      ).toBeEnabled()
      await page.keyboard.press('Escape')
      const request = page.waitForRequest(`**/api/v1/tasks/${task.id}/actions/`)
      if (action === 'send') {
        await workspace
          .getByRole('textbox')
          .fill('Use these settings for the reply')
        await workspace
          .getByRole('button', { name: 'Send message', exact: true })
          .click()
      } else {
        await workspace
          .getByRole('button', { name: 'Retry reply', exact: true })
          .click()
      }
      expect((await request).postDataJSON().action).toBe(
        action === 'send' ? 'plan_message' : 'retry',
      )
      await expect(
        workspace.getByRole('tab', { name: 'Activity' }),
      ).toHaveAttribute('aria-selected', 'true')
      await workspace.getByRole('tab', { name: 'Conversation' }).click()
      await expect(
        workspace.getByRole('button', { name: 'Stop reply' }),
      ).toBeVisible()
      await expect(
        workspace.getByRole('button', { name: /^Model and thinking:/ }),
      ).toBeDisabled()
      await expect(picker).toBeHidden()
      await expect(workspace.locator('.workflow-run').last()).toContainText(
        'example-sol · High',
      )
    })
  }

  for (const width of [320, 1280]) {
    for (const theme of ['light', 'dark']) {
      test(`model picker fits ${width}px in ${theme}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 850 })
        const workspace = await openPlanning(page, theme)
        const trigger = workspace.getByRole('button', {
          name: /^Model and thinking:/,
        })
        await trigger.click()
        const picker = page.getByRole('dialog', { name: 'Agent chat settings' })
        await expect(picker).toBeInViewport()
        const bounds = (await picker.boundingBox())!
        expect(bounds.x).toBeGreaterThanOrEqual(0)
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(width)
        await picker.getByLabel('Search models').fill('no-such-model')
        await expect(picker.getByText('No matching models.')).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(trigger).toBeFocused()
        expect(
          await workspace.evaluate(
            (element) => element.scrollWidth > element.clientWidth,
          ),
        ).toBe(false)
      })
    }
  }
})
