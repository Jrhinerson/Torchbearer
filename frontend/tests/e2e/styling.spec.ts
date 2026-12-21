import { operationsFixture } from './fixtures/operations'
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { palettes } from '../../src/app/theme'

const sampleTask = {
  id: '62954ac2-0195-4b7f-8f57-1dd59a343d21',
  title: 'Make the next decision explicit',
  description:
    'Clarify the goal, context, and approval criteria before implementation.',
  status: 'backlog',
  routing_mode: 'frontier',
  frontier_agent: 'codex',
  next_stage: null,
  stage_agents: {
    plan: 'codex',
    integrate: 'codex',
    code_review: 'codex',
  },
  repository: null,
  revision: 0,
  completed_at: null,
  latest_run: null,
  workspace_path: '',
  branch: '',
  base_commit: '',
  created_at: '2026-11-21T12:00:00Z',
  updated_at: '2026-11-21T12:00:00Z',
}

async function seedBoard(page: Page) {
  await page.route('**/api/v1/operations/?**', (route) =>
    route.fulfill({ json: operationsFixture([sampleTask]) }),
  )
  await page.goto('/')
  if ((page.viewportSize()?.width ?? 0) <= 760)
    await page.getByRole('button', { name: /^Backlog/ }).click()
  await expect(
    page.getByRole('article', { name: sampleTask.title }),
  ).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
}

async function openComposer(page: Page) {
  await page.getByRole('button', { name: 'New Task', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New task', exact: true })
  await expect(dialog.getByLabel('Title', { exact: false })).toBeFocused()
  return dialog
}

async function composerBounds(dialog: Locator) {
  // Workflow content can resize and recenter the dialog between browser calls.
  return dialog.getByRole('form').evaluate((form) => {
    const bounds = (element: Element) => {
      const { bottom, height, left, right, top, width } =
        element.getBoundingClientRect()
      return { bottom, height, left, right, top, width }
    }
    return {
      form: bounds(form),
      title: bounds(form.querySelector('#task-title')!),
      description: bounds(form.querySelector('#task-description')!),
      details: bounds(
        form.querySelector('section[aria-label="Task details"]')!,
      ),
    }
  })
}

function luminance(color: string) {
  const channels = color.startsWith('#')
    ? [1, 3, 5].map((offset) => parseInt(color.slice(offset, offset + 2), 16))
    : color
        .match(/[\d.]+/g)!
        .slice(0, 3)
        .map(Number)
  const linear = channels.map((channel) => {
    const value = channel / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return linear[0]! * 0.2126 + linear[1]! * 0.7152 + linear[2]! * 0.0722
}

function contrast(foreground: string, background: string) {
  const [low, high] = [luminance(foreground), luminance(background)].sort(
    (a, b) => a - b,
  )
  return (high! + 0.05) / (low! + 0.05)
}

async function expectReadable(locator: Locator) {
  const colors = await locator.evaluate((element) => {
    let surface: Element | null = element
    let background = 'rgba(0, 0, 0, 0)'
    while (surface) {
      background = getComputedStyle(surface).backgroundColor
      if (background !== 'rgba(0, 0, 0, 0)') break
      surface = surface.parentElement
    }
    return { foreground: getComputedStyle(element).color, background }
  })
  expect(
    contrast(colors.foreground, colors.background),
    JSON.stringify(colors),
  ).toBeGreaterThanOrEqual(4.5)
}

async function expectFits(page: Page, dialog: Locator) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true)
  expect(
    await dialog.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true)
  await expect
    .poll(() =>
      dialog.evaluate((element) => {
        const bounds = element.getBoundingClientRect()
        const { width, height, offsetLeft, offsetTop } = window.visualViewport!
        return Math.min(
          bounds.left - offsetLeft,
          bounds.top - offsetTop,
          offsetLeft + width - bounds.right,
          offsetTop + height - bounds.bottom,
        )
      }),
    )
    .toBeGreaterThanOrEqual(8)
}

test('renders Neutral Dark before JavaScript runs', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false })
  try {
    const page = await context.newPage()
    await page.goto('/')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(page.locator('html')).toHaveAttribute(
      'data-palette',
      'neutral',
    )
    await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark')
    await expect(page.locator('html')).toHaveCSS(
      'background-color',
      'rgb(23, 25, 29)',
    )
  } finally {
    await context.close()
  }
})

test('restores a saved palette before the app starts', async ({ page }) => {
  await page.route(/\/src\/main\.tsx(?:\?.*)?$/, (route) => route.abort())
  await page.addInitScript(() => {
    localStorage.setItem(
      'torchbearer:theme',
      JSON.stringify({ mode: 'light', light: 'ocean', dark: 'grove' }),
    )
  })
  await page.goto('/settings')
  const root = page.locator('html')
  await expect(root).toHaveAttribute('data-theme', 'light')
  await expect(root).toHaveAttribute('data-palette', 'ocean')
  await expect(root).toHaveCSS('background-color', 'rgb(240, 247, 250)')
  await expect(page.locator('#root')).toBeEmpty()
})

for (const storage of ['malformed', 'unknown values', 'unavailable'] as const) {
  test(`uses Neutral Dark with ${storage} theme storage`, async ({ page }) => {
    await page.addInitScript((storage) => {
      if (storage === 'unavailable') {
        Object.defineProperty(window, 'localStorage', {
          get() {
            throw new DOMException('Storage is disabled', 'SecurityError')
          },
        })
      } else {
        localStorage.setItem(
          'torchbearer:theme',
          storage === 'malformed'
            ? '{'
            : JSON.stringify({ mode: 'unknown', dark: 'unknown' }),
        )
      }
    }, storage)
    await seedBoard(page)
    const root = page.locator('html')
    await expect(root).toHaveAttribute('data-theme', 'dark')
    await expect(root).toHaveAttribute('data-palette', 'neutral')
    await expect(root).toHaveCSS('background-color', 'rgb(23, 25, 29)')
  })
}

test('uses actual locally served Inter fonts, including extended and italic faces', async ({
  page,
}) => {
  const fontURLs: string[] = []
  page.on('request', (request) => {
    if (request.resourceType() === 'font') fontURLs.push(request.url())
  })
  await seedBoard(page)
  const faces = await page.evaluate(async () => {
    const loaded = await Promise.all([
      document.fonts.load('400 14px "Inter Variable"', 'Torchbearer'),
      document.fonts.load('500 14px "Inter Variable"', 'Torchbearer'),
      document.fonts.load('600 14px "Inter Variable"', 'Torchbearer'),
      document.fonts.load('400 14px "Inter Variable"', 'Łódź'),
      document.fonts.load(
        'italic 400 14px "Inter Variable"',
        'Torchbearer Łódź',
      ),
    ])
    return loaded.map((group) =>
      group.map((face) => ({ status: face.status, family: face.family })),
    )
  })
  for (const group of faces) {
    expect(group.length).toBeGreaterThan(0)
    expect(group.every((face) => face.status === 'loaded')).toBe(true)
  }
  const session = await page.context().newCDPSession(page)
  await session.send('DOM.enable')
  await session.send('CSS.enable')
  const { root } = await session.send('DOM.getDocument')
  const { nodeId } = await session.send('DOM.querySelector', {
    nodeId: root.nodeId,
    selector: '.brand',
  })
  const { fonts } = await session.send('CSS.getPlatformFontsForNode', {
    nodeId,
  })
  expect(
    fonts.some(
      (font) => font.isCustomFont && font.familyName.startsWith('Inter'),
    ),
    JSON.stringify(fonts),
  ).toBe(true)
  expect(fontURLs.length).toBeGreaterThanOrEqual(4)
  expect(
    fontURLs.every((url) => new URL(url).origin === new URL(page.url()).origin),
  ).toBe(true)
})

test('keeps the workspace usable when font delivery fails', async ({
  page,
}) => {
  await page.route('**/*.woff2', (route) => route.abort())
  await seedBoard(page)
  expect(
    await page.evaluate(() =>
      [...document.fonts].some((face) => face.status === 'loaded'),
    ),
  ).toBe(false)
  const dialog = await openComposer(page)
  await expectFits(page, dialog)
  await dialog
    .getByLabel('Title', { exact: false })
    .fill('Fallback remains usable')
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(
    page.getByRole('button', { name: 'New Task', exact: true }),
  ).toBeFocused()
})

const themeVariants = ['dark', 'light'].flatMap((theme) =>
  palettes.map((palette) => ({ theme, palette })),
)

for (const { theme, palette } of themeVariants) {
  test(`${palette} ${theme} keeps controls, feedback, and browser chrome readable`, async ({
    page,
  }, testInfo) => {
    await seedBoard(page)
    await page.evaluate(
      ({ theme, palette }) => {
        document.documentElement.dataset.theme = theme
        document.documentElement.dataset.palette = palette
      },
      { theme, palette },
    )
    await expect(page.locator('html')).toHaveCSS('color-scheme', theme)
    const canvas = await page.evaluate(() =>
      getComputedStyle(document.documentElement)
        .getPropertyValue('--color-canvas')
        .trim(),
    )
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute(
      'content',
      canvas,
    )
    for (const selector of [
      '.brand',
      '.column-heading h2',
      '.task-count',
      '.task-tile h3',
      '.tile-state time',
      '.column-empty-state',
      '.app-footer',
    ]) {
      await expectReadable(page.locator(selector).first())
    }

    const roles = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement)
      return Object.fromEntries(
        [...style]
          .filter((name) => name.startsWith('--color-'))
          .map((name) => [name.slice(8), style.getPropertyValue(name).trim()]),
      )
    })
    const pairs: [string, string, number][] = []
    for (const background of [
      'canvas',
      'surface',
      'surface-raised',
      'surface-overlay',
      'input',
      'surface-hover',
      'surface-active',
    ]) {
      pairs.push(['text', background, 4.5], ['text-muted', background, 4.5])
    }
    for (const state of ['primary', 'primary-hover', 'primary-active'])
      pairs.push(['primary-text', state, 4.5])
    for (const status of ['success', 'warning', 'error', 'info'])
      pairs.push([status, `${status}-surface`, 4.5])
    for (const background of [
      'surface-raised',
      'surface-overlay',
      'error-hover',
      'error-active',
    ])
      pairs.push(['error', background, 4.5])
    for (const foreground of ['focus', 'input-border']) {
      for (const background of [
        'canvas',
        'surface',
        'surface-raised',
        'surface-overlay',
        'input',
      ])
        pairs.push([foreground, background, 3])
    }
    for (const [foreground, background, minimum] of pairs) {
      expect(
        contrast(roles[foreground]!, roles[background]!),
        `${foreground} on ${background}`,
      ).toBeGreaterThanOrEqual(minimum)
    }
    await page.screenshot({
      path: testInfo.outputPath(`board-${theme}.png`),
      fullPage: true,
    })

    const trigger = page.getByRole('button', { name: 'New Task', exact: true })
    const columns = page.getByRole('region', { name: 'Operations columns' })
    await page.bringToFront()
    await trigger.press('Tab')
    await expect(columns).toBeFocused()
    await expect(columns).toHaveCSS('outline-style', 'solid')

    const dialog = await openComposer(page)
    const title = dialog.getByLabel('Title', { exact: false })
    await title.fill('Preserve context on a failed save')
    await expect(title).toHaveCSS('outline-style', 'solid')
    await expect(title).toHaveCSS('outline-width', '2px')
    for (const selector of ['h2', '.field-label', '.optional', '.field']) {
      await expectReadable(dialog.locator(selector).first())
    }
    const save = dialog.getByRole('button', { name: 'Add to backlog' })
    await expectReadable(save)
    await save.hover()
    await expectReadable(save)
    await page.screenshot({
      path: testInfo.outputPath(`dialog-${theme}.png`),
      fullPage: true,
    })
    await page.route('**/api/v1/tasks/', (route) =>
      route.fulfill({
        status: 400,
        json: { title: ['Add a little more context before saving.'] },
      }),
    )
    await save.click()
    await expect(dialog.getByRole('alert')).toBeVisible()
    await expect(save).toBeEnabled()
    await expectReadable(save)
    await expectReadable(dialog.getByRole('alert'))
    await page.screenshot({
      path: testInfo.outputPath(`error-${theme}.png`),
      fullPage: true,
    })
    await page.keyboard.press('Escape')
    await expect(trigger).toBeFocused()
  })
}

test('places a wide description alongside scrollable project and agent controls', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await seedBoard(page)
  const dialog = await openComposer(page)
  const description = dialog.getByRole('textbox', { name: 'Description' })
  const details = dialog.getByRole('region', { name: 'Task details' })
  const project = details.getByRole('button', { name: /^Project optional/ })

  await expect(
    dialog.getByRole('combobox', { name: 'Work type' }),
  ).toBeEnabled()
  const collapsed = await composerBounds(dialog)
  expect(collapsed.title.width).toBeLessThanOrEqual(collapsed.form.width / 2)
  expect(collapsed.title.bottom).toBeLessThan(collapsed.description.top)
  expect(collapsed.description.right).toBeLessThan(collapsed.details.left)
  expect(collapsed.description.width).toBeGreaterThan(collapsed.details.width)

  await page.keyboard.press('Tab')
  await expect(description).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(project).toBeFocused()

  await project.click()
  await expect(
    dialog.getByRole('searchbox', { name: 'Search projects' }),
  ).toBeVisible()
  const expanded = await composerBounds(dialog)
  expect(expanded.details.height).toBeGreaterThanOrEqual(
    collapsed.details.height,
  )
  expect(expanded.description.height).toBeGreaterThanOrEqual(
    collapsed.description.height,
  )
  expect(await details.evaluate((el) => el.scrollHeight)).toBeGreaterThan(
    expanded.details.height,
  )
  await expectFits(page, dialog)
})

test('keeps new and edited tasks inside a resizing viewport with settings open', async ({
  page,
}, testInfo) => {
  await page.goto('/')
  const title = `Resize task ${Date.now()}`
  const body = 'Long issue description.\n'.repeat(500).slice(0, 10000)
  let dialog = await openComposer(page)
  await dialog.getByLabel('Title').fill(title)
  await dialog.getByRole('button', { name: /^Project optional/ }).click()
  await dialog
    .getByRole('button', { name: 'Select Browser fixture repository' })
    .click()
  await dialog.getByText(/Customize/).click()
  for (const mode of ['create', 'edit']) {
    if (mode === 'edit') {
      await page
        .getByRole('link', { name: `Open ${title}`, exact: true })
        .click()
      await page.getByRole('button', { name: 'Edit task', exact: true }).click()
      dialog = page.getByRole('dialog', { name: 'Edit task' })
      await expect(dialog.getByLabel('Description')).toHaveValue(body.trim())
    }
    const workflow = dialog.locator('.workflow-choice details')
    await expect(workflow.locator('p')).toBeHidden()
    await workflow.locator('summary').click()
    await expect(workflow.locator('p')).toBeVisible()
    const description = dialog.getByLabel('Description')
    const value = mode === 'create' ? body : 'Edited ' + body.slice(7)
    await description.fill(value)
    const action = dialog.getByRole('button', {
      name: mode === 'create' ? 'Add to backlog' : 'Save changes',
    })
    const last = dialog.getByLabel('Base branch', { exact: true })
    await expect(last).toBeEnabled()
    for (const [width, height] of [
      [1366, 768],
      [1088, 720],
      [1024, 600],
      [640, 450],
      [320, 640],
      [844, 390],
      [1280, 900],
    ] as const) {
      await page.setViewportSize({ width, height })
      await expectFits(page, dialog)
      const before = await composerBounds(dialog)
      if (width >= 1024) {
        expect(before.description.right).toBeLessThan(before.details.left)
        await expect(action).toBeInViewport({ ratio: 1 })
      }
      const boardScroll = await page.evaluate(() => window.scrollY)
      await last.scrollIntoViewIfNeeded()
      await expect(last).toBeInViewport({ ratio: 1 })
      if (width >= 1024) {
        expect((await composerBounds(dialog)).description).toEqual(
          before.description,
        )
        await expect(action).toBeInViewport({ ratio: 1 })
      }
      await action.scrollIntoViewIfNeeded()
      await expect(action).toBeInViewport({ ratio: 1 })
      await expectFits(page, dialog)
      await expect(description).toHaveValue(value)
      if (width === 1088 || width === 320)
        await page.screenshot({
          path: testInfo.outputPath(`${mode}-${width}.png`),
        })
      await dialog.getByLabel('Title').scrollIntoViewIfNeeded()
      expect(await page.evaluate(() => window.scrollY)).toBe(boardScroll)
    }
    if (mode === 'edit') {
      await page.setViewportSize({ width: 640, height: 450 })
      await page.route(
        '**/api/v1/tasks/*/',
        (route) =>
          route.fulfill({ status: 409, json: { detail: 'The task changed.' } }),
        { times: 1 },
      )
      await action.click()
      const reload = dialog.getByRole('button', {
        name: 'Discard edits and reload',
      })
      await expect(reload).toBeVisible()
      await expectFits(page, dialog)
      await reload.click()
      await expect(description).toHaveValue(body.trim())
      await description.fill(value)
    }
    await action.click()
    await expect(dialog).toHaveCount(0)
  }
})

test('follows a keyboard-sized visual viewport even when the layout viewport stays fixed', async ({
  page,
}) => {
  await seedBoard(page)
  const dialog = await openComposer(page)
  await page.evaluate(() => {
    const viewport = window.visualViewport!
    Object.defineProperties(viewport, {
      height: { value: 320, configurable: true },
      offsetTop: { value: 96, configurable: true },
      width: { value: 390, configurable: true },
      offsetLeft: { value: 48, configurable: true },
    })
    viewport.dispatchEvent(new Event('resize'))
  })
  await expectFits(page, dialog)
  await dialog
    .getByRole('button', { name: 'Add to backlog' })
    .scrollIntoViewIfNeeded()
  await page.evaluate(() => {
    const viewport = window.visualViewport!
    Reflect.deleteProperty(viewport, 'height')
    Reflect.deleteProperty(viewport, 'offsetTop')
    Reflect.deleteProperty(viewport, 'width')
    Reflect.deleteProperty(viewport, 'offsetLeft')
    viewport.dispatchEvent(new Event('resize'))
  })
  await expectFits(page, dialog)
  await expect(dialog.getByLabel('Title')).toBeInViewport()
})

test('stacks the dialog and keeps long content and error actions reachable at 320px', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await seedBoard(page)
  const dialog = await openComposer(page)
  const title = dialog.getByLabel('Title', { exact: false })
  await title.fill('A'.repeat(200))
  await expect(title).toHaveCSS('font-size', '16px')
  await expectFits(page, dialog)
  const bounds = await composerBounds(dialog)
  expect(bounds.title.width).toBe(bounds.description.width)
  expect(bounds.description.bottom).toBeLessThan(bounds.details.top)
  expect(bounds.description.width).toBe(bounds.details.width)
  await page.route('**/api/v1/tasks/', (route) =>
    route.fulfill({
      status: 400,
      json: {
        title: [
          'This task needs a clearer goal. Keep the draft and try again when you have more context.',
        ],
      },
    }),
  )
  await dialog.getByRole('button', { name: 'Add to backlog' }).click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await expectFits(page, dialog)
  for (const button of await dialog.getByRole('button').all()) {
    await button.scrollIntoViewIfNeeded()
    const bounds = (await button.boundingBox())!
    expect(bounds.width).toBeGreaterThanOrEqual(44)
    expect(bounds.height).toBeGreaterThanOrEqual(44)
  }
  await page.screenshot({
    path: testInfo.outputPath('dialog-320px.png'),
  })
})

test('supports 200% text sizing and desktop zoom-equivalent reflow', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await seedBoard(page)
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%'
  })
  const dialog = await openComposer(page)
  await expect(dialog.getByLabel('Title', { exact: false })).toHaveCSS(
    'font-size',
    '28px',
  )
  await expectFits(page, dialog)
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  // At 200% desktop browser zoom, a 1280x900 window exposes about 640x450 CSS pixels.
  await page.evaluate(() => {
    document.documentElement.style.fontSize = ''
  })
  await page.setViewportSize({ width: 640, height: 450 })
  await openComposer(page)
  await expectFits(page, dialog)
  await page.route('**/api/v1/tasks/', (route) =>
    route.fulfill({
      status: 400,
      json: { title: ['Add a little more context before saving.'] },
    }),
  )
  await dialog.getByRole('textbox', { name: 'Title' }).fill('Keep the draft')
  await dialog.getByRole('button', { name: 'Add to backlog' }).click()
  await expect(
    dialog.getByRole('alert').filter({ hasText: 'Add a little more context' }),
  ).toBeInViewport()
  await expectFits(page, dialog)
  await page.screenshot({
    path: testInfo.outputPath('dialog-zoom-reflow.png'),
  })
})

test('shows readable pending controls and keeps a saving dialog open', async ({
  page,
}) => {
  await seedBoard(page)
  let releaseSave!: () => void
  const held = new Promise<void>((resolve) => {
    releaseSave = resolve
  })
  await page.route('**/api/v1/tasks/', async (route) => {
    await held
    await route.fulfill({
      status: 201,
      json: {
        ...sampleTask,
        id: 'ecb4aac9-e6fa-41e2-b803-089899a13bf4',
        title: 'Finish the decision',
      },
    })
  })
  const dialog = await openComposer(page)
  await dialog.getByLabel('Title', { exact: false }).fill('Finish the decision')
  await dialog.getByRole('button', { name: 'Add to backlog' }).click()
  try {
    const pending = dialog.getByRole('button', { name: 'Adding task' })
    await expect(pending).toBeDisabled()
    await expect(pending).toHaveAttribute('aria-busy', 'true')
    await expect(pending).toHaveCSS('cursor', 'progress')
    await expectReadable(pending)
    await page.keyboard.press('Escape')
    await expect(dialog).toBeVisible()
  } finally {
    releaseSave()
  }
  await expect(dialog).not.toBeVisible()
})

test('removes feedback transitions when reduced motion is requested', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await seedBoard(page)
  const trigger = page.getByRole('button', { name: 'New Task', exact: true })
  await expect(trigger).toHaveCSS('transition-duration', '0s')
})
