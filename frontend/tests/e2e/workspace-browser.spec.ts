import { expect, test } from '@playwright/test'
import type { Locator } from '@playwright/test'
import { createServer } from 'node:http'
import type { RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'

async function serve(listener: RequestListener) {
  const server = createServer(listener)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

async function viewportPoint(viewport: Locator, x: number, y: number) {
  const box = (await viewport.boundingBox())!
  return {
    x: (box.width * x) / 1100,
    y: (box.height * y) / 700,
  }
}

test('browses and annotates a dev server from the workspace page', async ({
  page,
}) => {
  let otherRequests = 0
  const other = await serve((_request, response) => {
    otherRequests++
    response.end('Different origin')
  })
  const fixture = await serve((request, response) => {
    if (request.url === '/redirect') {
      response.writeHead(302, { Location: other.origin + '/outside' }).end()
      return
    }
    if (request.url === '/next') {
      response.writeHead(302, { Location: '/landed' }).end()
      return
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    response.end(`<!doctype html>
      <title>Preview fixture</title>
      <style>
        form { position:absolute; top:24px; left:24px; }
        button { position:absolute; top:90px; left:24px; width:150px; height:40px; }
      </style>
      <form action="/typed"><input name="query" aria-label="Query"></form>
      <button id="save-button" onpointerenter="document.title = 'Save action preview'" onclick="location.href = '/clicked'">Save changes</button>
    `)
  })

  try {
    await page.goto('/')
    const token = (await (await page.request.get('/api/v1/csrf/')).json())
      .csrfToken
    const headers = { 'X-CSRFToken': token }
    const repositories = await (
      await page.request.get('/api/v1/repositories/')
    ).json()
    const title = `Workspace browser fixture ${Date.now()}`
    const created = await (
      await page.request.post('/api/v1/tasks/', {
        headers,
        data: { title, repository: repositories[0].id },
      })
    ).json()
    const actions = `/api/v1/tasks/${created.id}/actions/`
    const start = await page.request.post(actions, {
      headers,
      data: { action: 'start', revision: created.revision },
    })
    expect(start.ok()).toBeTruthy()

    await page.getByRole('link', { name: `Open ${title}` }).click()
    const workspace = page.getByRole('region', { name: title, exact: true })
    await workspace
      .getByRole('tab', { name: 'Conversation', exact: true })
      .click()
    const composer = workspace.getByLabel('Message your planning agent')
    await composer.fill('Keep this draft')
    const browserToggle = workspace.getByRole('button', {
      name: 'Browser',
      exact: true,
    })
    await browserToggle.click()
    await expect(composer).toBeVisible()
    const browser = workspace.getByRole('complementary', { name: 'Browser' })
    const address = browser.getByRole('textbox', { name: 'Browser address' })
    const go = browser.getByRole('button', { name: 'Go' })
    await address.fill(fixture.origin)
    const opening = page.waitForResponse(
      (response) =>
        response.url().endsWith(`/tasks/${created.id}/browser/`) &&
        response.request().method() === 'POST',
    )
    await go.click()
    const opened = await opening
    expect(opened.status(), await opened.text()).toBe(201)
    const { session, version } = await opened.json()
    const sessionUrl = `/api/v1/tasks/${created.id}/browser/${session}/`
    const viewport = browser.getByRole('img', { name: 'Browser viewport' })
    await expect(viewport).toBeVisible()
    await expect(viewport).not.toHaveAttribute('width', '1100')
    await expect(
      workspace.getByRole('button', {
        name: 'Approve plan & start Integrate',
        exact: true,
      }),
    ).toBeVisible()
    const initialWidth = Number(await viewport.getAttribute('width'))
    const divider = workspace.getByRole('separator', {
      name: 'Resize chat and browser panes',
    })
    const edge = (await divider.boundingBox())!
    await page.mouse.move(edge.x + edge.width / 2, edge.y + 50)
    await page.mouse.down()
    await page.mouse.move(edge.x - 100, edge.y + 50, { steps: 5 })
    await page.mouse.up()
    await expect(
      workspace.locator('.planning-workspace-context'),
    ).toBeInViewport()
    await expect(
      workspace.getByRole('button', { name: /^Model and thinking:/ }),
    ).toBeInViewport()
    await expect(
      workspace.getByRole('button', { name: 'Send message', exact: true }),
    ).toBeInViewport()
    await expect
      .poll(async () => Number(await viewport.getAttribute('width')))
      .toBeGreaterThan(initialWidth)
    const preset = browser.getByRole('combobox', { name: 'Viewport preset' })
    await preset.selectOption('390')
    await expect(viewport).toHaveAttribute('width', '390')
    await expect(viewport).toHaveAttribute('height', '844')
    await preset.selectOption('custom')
    await browser
      .getByRole('spinbutton', { name: 'Viewport width in pixels' })
      .fill('1100')
    await browser
      .getByRole('spinbutton', { name: 'Viewport height in pixels' })
      .fill('700')
    await browser.getByRole('button', { name: 'Set size' }).click()
    await expect(viewport).toHaveAttribute('width', '1100')
    await expect(viewport).toHaveAttribute('height', '700')
    await browser.getByRole('button', { name: 'Close browser pane' }).click()
    await expect(browser).toBeHidden()
    await expect(browserToggle).toBeFocused()
    await browserToggle.click()
    await expect(address).toHaveValue(fixture.origin + '/')
    await expect(
      browser.getByText('Preview fixture', { exact: true }),
    ).toBeVisible()
    await expect(
      browser.getByRole('button', { name: 'Back', exact: true }),
    ).toBeDisabled()
    await viewport.hover({ position: await viewportPoint(viewport, 80, 110) })
    await expect(
      browser.getByText('Save action preview', { exact: true }),
    ).toBeVisible()

    await viewport.click({ position: await viewportPoint(viewport, 75, 34) })
    await page.keyboard.type('Torch')
    await page.keyboard.press('Enter')
    await expect(address).toHaveValue(fixture.origin + '/typed?query=Torch')
    await address.fill(fixture.origin + '/next')
    await go.click()
    await expect(address).toHaveValue(fixture.origin + '/landed')
    await browser.getByRole('button', { name: 'Back', exact: true }).click()
    await expect(address).toHaveValue(fixture.origin + '/typed?query=Torch')
    await browser.getByRole('button', { name: 'Forward', exact: true }).click()
    await expect(address).toHaveValue(fixture.origin + '/landed')
    await address.fill(fixture.origin + '/redirect')
    await go.click()
    await expect(address).toHaveValue(other.origin + '/outside')
    await expect(browser.getByRole('alert')).toContainText(
      'outside the current browser session',
    )
    expect(otherRequests).toBe(0)
    await browser.getByRole('button', { name: 'Back', exact: true }).click()
    await expect(address).toHaveValue(fixture.origin + '/landed')
    const stale = await page.request.post(sessionUrl + 'pick/', {
      headers,
      data: {
        kind: 'element',
        x: 80,
        y: 110,
        version,
        scroll_x: 0,
        scroll_y: 0,
      },
    })
    expect(stale.status()).toBe(409)
    const otherTask = await (
      await page.request.post('/api/v1/tasks/', {
        headers,
        data: {
          title: 'Another workspace browser',
          repository: repositories[0].id,
        },
      })
    ).json()
    expect(
      (
        await page.request.get(
          `/api/v1/tasks/${otherTask.id}/browser/${session}/`,
        )
      ).status(),
    ).toBe(404)

    await expect(
      browser.getByRole('button', { name: 'Browse', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true')
    await browser.getByRole('button', { name: 'Pick element' }).click()
    const elementPoint = await viewportPoint(viewport, 80, 110)
    await viewport.hover({ position: elementPoint })
    await expect(browser.locator('.browser-highlight-label')).toHaveText(
      '#save-button',
    )
    await expect(
      browser.getByText('Preview fixture', { exact: true }),
    ).toBeVisible()
    await viewport.click({ position: elementPoint })
    const comment = browser.getByRole('textbox', { name: 'Annotation comment' })
    await expect(comment).toBeFocused()
    await expect(
      browser.getByText('#save-button', { exact: true }),
    ).toBeVisible()
    await comment.fill('Make the save action more prominent.')
    const grip = browser.getByRole('button', { name: 'Detach browser' })
    const gripBox = (await grip.boundingBox())!
    const openedPopup = page.waitForEvent('popup')
    await page.mouse.move(gripBox.x + 12, gripBox.y + 12)
    await page.mouse.down()
    await page.mouse.move(gripBox.x - 70, gripBox.y + 50, { steps: 5 })
    await page.mouse.up()
    const popup = await openedPopup
    await expect(popup.locator('html')).toHaveAttribute('data-theme', 'dark')
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'light'
      document.documentElement.dataset.palette = 'grove'
    })
    await expect(popup.locator('html')).toHaveAttribute('data-palette', 'grove')
    await expect(popup.locator('html')).toHaveCSS('color-scheme', 'light')
    await expect(
      popup.getByRole('img', { name: 'Browser viewport' }),
    ).toHaveAttribute('width', '1100')
    await expect(
      popup.getByRole('textbox', { name: 'Browser address' }),
    ).toHaveValue(fixture.origin + '/landed')
    await expect(composer).toBeVisible()
    await expect(
      popup.getByRole('textbox', { name: 'Annotation comment' }),
    ).toHaveValue('Make the save action more prominent.')
    await popup.getByRole('button', { name: 'Attach to draft' }).click()
    await expect(composer).toBeFocused()
    await popup.getByRole('button', { name: 'Dock browser' }).click()
    await expect(address).toHaveValue(fixture.origin + '/landed')
    const reopenedPopup = page.waitForEvent('popup')
    await browser.getByRole('button', { name: 'Pop out' }).click()
    await (await reopenedPopup).close()
    await expect(address).toHaveValue(fixture.origin + '/landed')
    await expect(composer).toHaveValue('Keep this draft')
    await expect(
      workspace.getByRole('list', { name: 'Browser annotations' }),
    ).toContainText('Make the save action more prominent.')
    await expect(
      workspace.getByRole('list', { name: 'Planning conversation' }),
    ).not.toContainText('Make the save action more prominent.')

    await expect(address).toHaveValue(fixture.origin + '/landed')
    await page.setViewportSize({ width: 390, height: 844 })
    await browser.getByRole('button', { name: 'Select region' }).click()
    await viewport.scrollIntoViewIfNeeded()
    const bounds = (await viewport.boundingBox())!
    const startPoint = await viewportPoint(viewport, 220, 145)
    const endPoint = await viewportPoint(viewport, 350, 245)
    await page.mouse.move(bounds.x + startPoint.x, bounds.y + startPoint.y)
    await page.mouse.down()
    await page.mouse.move(bounds.x + endPoint.x, bounds.y + endPoint.y, {
      steps: 3,
    })
    await page.mouse.up()
    await comment.fill('Review spacing here.')
    await browser.getByRole('button', { name: 'Attach to draft' }).click()
    await page.setViewportSize({ width: 1280, height: 720 })

    await composer.fill('x'.repeat(3980))
    await expect(
      workspace.getByText('Shorten the draft or remove annotations', {
        exact: false,
      }),
    ).toBeVisible()
    await expect(
      workspace.getByRole('button', { name: 'Send message' }),
    ).toBeDisabled()
    await composer.fill('Keep this draft')
    const sending = page.waitForResponse(
      (response) =>
        response.url().endsWith(actions) &&
        response.request().method() === 'POST',
    )
    await workspace.getByRole('button', { name: 'Send message' }).click()
    const sent = await sending
    expect(sent.ok(), await sent.text()).toBeTruthy()
    const { feedback } = sent.request().postDataJSON()
    expect(feedback).toContain('Element: #save-button (Save changes)')
    expect(feedback).toContain('Region:')
    expect(feedback).toContain('Review spacing here.')
    await expect(
      workspace.getByRole('list', { name: 'Browser annotations' }),
    ).toHaveCount(0)
    await expect
      .poll(async () => {
        const { runs } = await (
          await page.request.get(`/api/v1/tasks/${created.id}/runs/`)
        ).json()
        return runs.find((run: { sequence: number }) => run.sequence === 2)
          ?.input_context?.feedback
      })
      .toBe(feedback)

    const closed = page.waitForResponse(
      (response) =>
        response.url().endsWith(sessionUrl) &&
        response.request().method() === 'DELETE',
    )
    await workspace.getByRole('button', { name: 'Back to Board' }).click()
    expect((await closed).status()).toBe(204)
    expect((await page.request.get(sessionUrl)).status()).toBe(404)
    await page.getByRole('link', { name: `Open ${title}` }).click()
    await workspace
      .getByRole('button', { name: 'Browser', exact: true })
      .click()
    await expect(address).toHaveValue('')
    await expect(viewport).toHaveCount(0)
  } finally {
    await fixture.close()
    await other.close()
  }
})
