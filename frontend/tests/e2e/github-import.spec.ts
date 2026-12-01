import { expect, test } from '@playwright/test'

test('imports a GitHub issue into an editable task and keeps its card link', async ({
  page,
}) => {
  await page.route('**/api/v1/connections/github/browse/', async (route) => {
    const request = route.request()
    expect(request.headers()['x-csrftoken']).toBeTruthy()
    const {
      installation_id,
      repository,
      page: pageNumber,
    } = request.postDataJSON()
    const items = repository
      ? pageNumber === 1
        ? []
        : [
            {
              repository,
              number: 42,
              title: 'Fix a timeout',
              body: 'Steps to reproduce.',
            },
          ]
      : installation_id
        ? [{ name: 'octo/project' }]
        : [{ id: 7, login: 'octo' }]
    await route.fulfill({
      json: { items, has_next: repository && pageNumber === 1 ? true : false },
    })
  })

  await page.goto('/')
  const pull = page.getByRole('button', { name: 'Pull from GitHub' })
  await pull.click()
  const picker = page.getByRole('dialog', { name: 'Pull from GitHub' })
  await picker.getByRole('button', { name: 'octo', exact: true }).click()
  await picker.getByRole('button', { name: 'octo/project' }).click()
  await expect(picker.getByText('No issues on this page.')).toBeVisible()
  await picker.getByRole('button', { name: 'Next page' }).click()
  await picker.getByRole('button', { name: '#42 Fix a timeout' }).click()

  const composer = page.getByRole('dialog', { name: 'New task' })
  const titleField = composer.getByLabel('Title')
  const descriptionField = composer.getByLabel('Description')
  const source = composer.getByRole('link', {
    name: 'Open GitHub issue octo/project#42',
  })
  await expect(titleField).toHaveValue('Fix a timeout')
  await expect(titleField).toBeFocused()
  await expect(descriptionField).toHaveValue('Steps to reproduce.')
  await expect(source).toHaveText('#42')
  await expect(source).toHaveAttribute(
    'href',
    'https://github.com/octo/project/issues/42',
  )
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 800 })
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
  const metadata = card.locator('.task-project')
  await expect(metadata).toHaveText('Browser fixture repository #42')
  const issue = metadata.getByRole('link', { name: 'GitHub #42' })
  await expect(issue).toHaveAttribute(
    'href',
    'https://github.com/octo/project/issues/42',
  )
  await page.reload()
  await expect(issue).toBeVisible()
  await card
    .getByRole('button', { name: `Expand ${title}`, exact: true })
    .click()
  await expect(card).toContainText(description)

  await page.getByRole('button', { name: 'New Task', exact: true }).click()
  await expect(
    composer.getByRole('link', { name: /^Open GitHub issue/ }),
  ).toHaveCount(0)
})
