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
  await expect(composer.getByLabel('Title')).toHaveValue('Fix a timeout')
  await expect(composer.getByLabel('Description')).toHaveValue(
    'Steps to reproduce.',
  )
  const title = `Investigate the timeout ${Date.now()}`
  await composer.getByLabel('Title').fill(title)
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
})
