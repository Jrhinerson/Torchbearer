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
  workspace_path: '',
  branch: '',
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
    state: status === 'plan' ? 'blocked' : 'succeeded',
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
  const currentTask = {
    ...task,
    status: status === 'retro' ? 'final_approval' : status,
    latest_run: attempts.at(-1),
    completed_at: completed ? timestamp : null,
    workspace_path: 'C:/fixtures/task-workspace',
    branch: 'torchbearer/task',
  }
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
        diff: '+Reviewed change',
        truncated: false,
      },
    }),
  )
  await page.goto('/')
  await page.evaluate((value) => {
    document.documentElement.dataset.theme = value
  }, theme)
  await expect(page.locator('html')).toHaveCSS('color-scheme', theme)
  await page
    .getByRole('button', { name: `Open ${task.title}`, exact: true })
    .click()
  const workspace = page.getByRole('region', { name: task.title, exact: true })
  await workspace.getByRole('tab', { name: 'Workspace', exact: true }).click()
  return workspace
}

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
        const navigation = page.getByRole('navigation', {
          name: 'Main navigation',
        })
        await expect(navigation).toBeVisible()
        const navBounds = (await navigation.boundingBox())!
        const workspaceBounds = (await workspace.boundingBox())!
        expect(navBounds.y + navBounds.height).toBeLessThanOrEqual(
          workspaceBounds.y,
        )
        const projects = page.getByRole('navigation', { name: 'Projects' })
        const toggle = page.getByRole('button', {
          name: 'Projects',
          exact: true,
        })
        await expect(toggle).toHaveAttribute('aria-expanded', 'false')
        const allProjects = projects.getByRole('link', { name: 'All projects' })
        await expect(allProjects).toBeHidden()
        await toggle.click()
        await expect(allProjects).toBeVisible()
        await toggle.click()
        await expect(allProjects).toBeHidden()
        expect(
          (await workspace.locator('.workspace-heading').boundingBox())!.height,
        ).toBeLessThan(160)
        expect(
          (await workspace
            .getByRole('tablist', { name: 'Task views' })
            .boundingBox())!.height,
        ).toBeLessThan(80)
      }
      const label =
        status === 'backlog'
          ? 'Refinement answers or instructions'
          : 'Retrospective focus or feedback'
      await expect(workspace.getByLabel(label)).toBeInViewport()
      await expect(
        workspace.locator('.planning-composer .task-agent-logo'),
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
        page.getByRole('button', { name: `Open ${task.title}`, exact: true }),
      ).toBeFocused()
      expect(pageErrors).toEqual([])
    })
  }
}

const reviewStages = [
  {
    status: 'integrate',
    count: 2,
    approve: 'Approve implementation & start Code Review',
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
      await expect(
        workspace.getByRole('button', { name: stage.approve, exact: true }),
      ).toBeEnabled()
      await expect(composer).toBeInViewport()
      if (width === 1280 && stage.status === 'integrate') {
        const evidence = workspace.locator('.inspector-evidence')
        await expect(evidence).not.toHaveAttribute('open', '')
        await evidence.getByText('Evidence', { exact: true }).click()
        await expect(evidence.locator('.evidence-list code')).toHaveText(
          'python -m pytest',
        )
        await evidence.getByText('Evidence', { exact: true }).click()
        await expect(evidence).not.toHaveAttribute('open', '')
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
      await workspace.getByRole('tab', { name: 'Changes', exact: true }).click()
      await expect(
        workspace.getByText('+Reviewed change', { exact: true }),
      ).toBeVisible()
      await workspace
        .getByRole('tab', { name: 'Workspace', exact: true })
        .click()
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
      page.getByRole('button', { name: `Open ${task.title}`, exact: true }),
    ).toBeFocused()
  })
}
