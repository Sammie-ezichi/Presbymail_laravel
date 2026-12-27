import { test, expect } from '@playwright/test';

async function login(page, draft = null) {
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const result = url.pathname === '/api/login' ? { email: 'office@pcnonline.ng' }
      : url.pathname === '/api/message/7' ? { message: draft }
      : url.pathname === '/api/folder/drafts' ? {
        messages: [{ uid: 7, folder: 'drafts', subject: 'Saved letter', from: 'office@pcnonline.ng', to: 'one@example.com' }],
      }
      : url.pathname === '/api/send' ? { message: 'Your email has been sent.' }
      : { messages: [], folders: [], hasMore: false, nextBefore: null };
    await route.fulfill({ json: { status: 'success', ...result } });
  });
  await page.goto('/');
  await page.getByLabel('Institutional Email').fill('office@pcnonline.ng');
  await page.getByLabel('Password', { exact: true }).fill('test-password');
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Sign Out' })).toBeVisible();
}

test('formats a new email and submits HTML with readable plain text', async ({ page }) => {
  await login(page);
  await page.getByRole('button', { name: /Compose/ }).click();
  await page.getByRole('dialog').getByLabel('To', { exact: true }).fill('one@example.com');
  const editor = page.getByRole('textbox', { name: 'Message', exact: true });
  await editor.fill('Hello parish');
  await editor.press('ControlOrMeta+a');
  await page.getByRole('button', { name: 'Bold', exact: true }).click();
  await expect(editor.locator('strong')).toHaveText('Hello parish');
  await page.getByRole('button', { name: 'Italic', exact: true }).click();
  await expect(editor.locator('em')).toHaveText('Hello parish');
  await page.getByRole('button', { name: 'Underline', exact: true }).click();
  await expect(editor.locator('u')).toHaveText('Hello parish');
  const request = page.waitForRequest('**/api/send');
  await page.getByRole('button', { name: 'Send Message', exact: true }).click();
  const payload = (await request).postData();
  expect(payload).toContain('name="messageHtml"');
  expect(payload).toContain('<strong>');
  expect(payload).toContain('<em>');
  expect(payload).toContain('<u>');
  expect(payload).toMatch(/name="message"\r\n\r\nHello parish/);
});

test('reopens a formatted draft and saves the formatting without edits', async ({ page }) => {
  await login(page, { uid: 7, to: 'one@example.com', subject: 'Saved letter',
    text: 'A saved letter', html: '<p>A <strong>saved</strong> <em>letter</em></p>', attachments: [] });
  await page.getByRole('button', { name: /Drafts/ }).click();
  await page.getByRole('button').filter({ hasText: 'Saved letter' }).click();
  const editor = page.getByRole('textbox', { name: 'Message', exact: true });
  await expect(editor.locator('strong')).toHaveText('saved');
  await expect(editor.locator('em')).toHaveText('letter');
  const request = page.waitForRequest(request => request.url().endsWith('/api/drafts') && request.method() === 'POST');
  await page.getByRole('button', { name: 'Save Draft', exact: true }).click();
  expect((await request).postData()).toContain('<strong>saved</strong>');
});

test('rejects an empty message and unsafe links', async ({ page }) => {
  await login(page);
  await page.getByRole('button', { name: /Compose/ }).click();
  await page.getByRole('dialog').getByLabel('To', { exact: true }).fill('one@example.com');
  await page.getByRole('button', { name: 'Send Message', exact: true }).click();
  await expect(page.getByText('Please write your email message.')).toBeVisible();
  const editor = page.getByRole('textbox', { name: 'Message', exact: true });
  await editor.fill('Hello parish');
  await editor.press('ControlOrMeta+a');
  await page.getByRole('button', { name: 'Insert or edit link' }).click();
  await page.getByLabel('Link address').fill('javascript:alert(1)');
  await page.getByRole('button', { name: 'Apply link' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Use a full https://' })).toBeVisible();
  await expect(editor.locator('a')).toHaveCount(0);
  await page.getByLabel('Link address').fill('https://example.com');
  await page.getByRole('button', { name: 'Apply link' }).click();
  await expect(editor.locator('a')).toHaveAttribute('href', 'https://example.com');
});
