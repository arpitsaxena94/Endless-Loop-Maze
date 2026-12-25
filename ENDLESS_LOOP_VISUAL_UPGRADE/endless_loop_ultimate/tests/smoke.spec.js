import { test, expect } from '@playwright/test';

test('desktop game shell starts and renders the maze canvas', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('/');
  await expect(page).toHaveTitle(/ENDLESS LOOP/);
  await expect(page.locator('#start')).toBeVisible();
  await page.locator('#newGameBtn').click();
  await expect(page.locator('#start')).toBeHidden();
  await expect(page.locator('#view')).toBeVisible();
  const canvas = await page.locator('#view').evaluate(el => ({ width: el.width, height: el.height }));
  expect(canvas.width).toBeGreaterThan(0);
  expect(canvas.height).toBeGreaterThan(0);
  expect(pageErrors).toEqual([]);
});

test('view mode toggles between first-person and 2D map', async ({ page }) => {
  await page.goto('/');
  await page.locator('#newGameBtn').click();
  await page.locator('#viewToggle').click();
  await expect(page.locator('#viewToggle')).toHaveText('3D View');
  await page.locator('#viewToggle').click();
  await expect(page.locator('#viewToggle')).toHaveText('2D Map');
});

test('directional touch controls can move from the starting corridor', async ({ page }) => {
  await page.goto('/');
  await page.locator('#newGameBtn').click();
  await page.evaluate(() => window.eval('map[1][2]=0; map[2][1]=0;'));
  await page.locator('[data-move="forward"]').click();
  await page.locator('[data-move="right"]').click();
  await expect(page.locator('#moveTop')).toContainText(/STEPS · [1-9]\d*/);
});

test('mobile portrait and landscape layouts fit the viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.locator('#newGameBtn').click();
  await expect(page.locator('.controls')).toBeVisible();
  const portrait = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    content: document.documentElement.scrollWidth,
    columns: getComputedStyle(document.querySelector('.layout')).gridTemplateColumns
  }));
  expect(portrait.content).toBeLessThanOrEqual(portrait.viewport + 1);
  expect(portrait.columns.trim().split(/\s+/)).toHaveLength(1);

  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForTimeout(100);
  const landscape = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    content: document.documentElement.scrollWidth
  }));
  expect(landscape.content).toBeLessThanOrEqual(landscape.viewport + 1);
  await expect(page.locator('#view')).toBeVisible();
});

test('save button persists the game on this device', async ({ page }) => {
  await page.goto('/');
  await page.locator('#newGameBtn').click();
  await page.locator('#saveBtn').click();
  await expect(page.locator('#message')).toContainText('Journey saved');
  const saved = await page.evaluate(() => Boolean(localStorage.getItem('endlessLoopSave')));
  expect(saved).toBe(true);
});

test('PWA manifest is available and declares the app identity', async ({ page, request }) => {
  await page.goto('/');
  const response = await request.get('/manifest.json');
  expect(response.ok()).toBe(true);
  const manifest = await response.json();
  expect(manifest.name).toMatch(/Endless Loop/i);
  expect(manifest.icons.length).toBeGreaterThan(0);
});


test('V2 store opens with both Google Play and Razorpay purchase options', async ({ page }) => {
  await page.goto('/');
  await page.locator('#newGameBtn').click();
  await page.locator('#storeBtn').click();
  await expect(page.locator('#storeOverlay')).toBeVisible();
  await expect(page.locator('#storeTitle')).toHaveText('The Memory Vault');
  await expect(page.locator('#storeOverlay')).toContainText('Google Play');
  await expect(page.locator('#storeOverlay')).toContainText('Razorpay');
  await expect(page.locator('#storeOverlay')).toContainText('₹149');
  await expect(page.locator('#storeOverlay')).toContainText('₹39');
});

test('V2 checkout requires a signed-in player and restore is Android-only', async ({ page }) => {
  await page.goto('/');
  await page.locator('#newGameBtn').click();
  await page.locator('#storeBtn').click();
  await page.locator('[data-store-action="premium"]').click();
  await expect(page.locator('#storeStatus')).toContainText('Sign in to your player account before paying. No charge has been made.');
  await expect(page.locator('#accountOverlay')).toBeVisible();
  // The sign-in prompt correctly blocks the store; close it before testing restore's signed-out message.
  await page.locator('#closeAccountBtn').click();
  await page.locator('#storeBtn').click();
  await page.locator('#restoreBtn').click();
  await expect(page.locator('#storeStatus')).toContainText('Restore is available in the Android app only.');
  await page.locator('#closeStoreBtn').click();
  await expect(page.locator('#storeOverlay')).toBeHidden();
});


test('V2 player account overlay opens without blocking offline play', async ({ page }) => {
  await page.goto('/');
  await page.locator('#newGameBtn').click();
  await page.locator('#accountBtn').click();
  await expect(page.locator('#accountOverlay')).toBeVisible();
  await expect(page.locator('#accountSignedOut')).toBeVisible();
  await expect(page.locator('#accountEmail')).toHaveAttribute('type', 'email');
  await expect(page.locator('#accountPassword')).toHaveAttribute('minlength', '10');
  await page.locator('#closeAccountBtn').click();
  await expect(page.locator('#accountOverlay')).toBeHidden();
  await expect(page.locator('#view')).toBeVisible();
});

test('V2 local save records a timestamp for cloud conflict resolution', async ({ page }) => {
  await page.goto('/');
  await page.locator('#newGameBtn').click();
  await page.locator('#saveBtn').click();
  const savedAt = await page.evaluate(() => JSON.parse(localStorage.getItem('endlessLoopSave')).savedAt);
  expect(savedAt).toBeGreaterThan(0);
});
