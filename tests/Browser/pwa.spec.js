import { test, expect } from '@playwright/test';

test('provides an installable manifest and offline fallback without caching private data', async ({ page, context }) => {
  await page.goto('/');
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
    }
    await fetch('/api/health');
  });
  const manifest = await page.evaluate(async () => (await fetch('/manifest.webmanifest')).json());
  expect(manifest.display).toBe('standalone');
  expect(manifest.start_url).toBe('/');
  const cdp = await context.newCDPSession(page);
  await expect.poll(async () => {
    const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
    return installabilityErrors.filter(error => error.errorId !== 'in-incognito');
  }).toEqual([]);
  const cached = await page.evaluate(async () => {
    const cache = await caches.open('presbymail-public-v1');
    return (await cache.keys()).map(request => new URL(request.url).pathname).sort();
  });
  expect(cached).toEqual(['/offline.html', '/presbymail-logo.png']);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', { name: "You're offline" })).toBeVisible();
  await context.setOffline(false);
  await page.getByRole('link', { name: 'Try again' }).click();
  await expect(page.getByRole('button', { name: 'Sign In' })).toBeVisible();
});
