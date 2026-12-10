/**
 * Several devices, one login: the cloud is the single source of truth and nothing is ever created twice.
 * Uses a local stand-in for Supabase (tests/e2e/fake-supabase.ts) — no real data involved.
 */
import { test, expect, type Browser, type Page } from '@playwright/test';
import { FakeSupabase } from './fake-supabase';

const PORT = 54400;
const cloud = new FakeSupabase();
const EMAIL = 'owner@example.test';
const PW = 'a-long-test-password';
const NOW = new Date('2026-12-10T10:00:00+10:30'); // a Thursday

test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => cloud.start(PORT));
test.afterAll(async () => cloud.stop());
test.beforeEach(({}, info) => {
  test.skip(info.project.name !== 'desktop', 'multi-device flows run once (they open their own phone + laptop)');
  cloud.reset();
});

async function device(browser: Browser, kind: 'phone' | 'laptop') {
  const ctx = await browser.newContext(
    { bypassCSP: true, ...(kind === 'phone' ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1360, height: 900 } }) },
  );
  await ctx.addInitScript((url) => {
    if (!localStorage.getItem('mm_cloud')) localStorage.setItem('mm_cloud', JSON.stringify({ url, key: 'test-publishable-key-0000' }));
  }, `http://127.0.0.1:${PORT}`);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  if (process.env.SYNC_DEBUG) {
    page.on('console', (m) => console.log(`[${kind}] ${m.type()}: ${m.text()}`));
    page.on('requestfailed', (r) => console.log(`[${kind}] FAILED ${r.method()} ${r.url()} ${r.failure()?.errorText}`));
    page.on('response', (r) => r.url().includes(':54400') && console.log(`[${kind}] ${r.status()} ${r.request().method()} ${r.url().slice(0, 120)}`));
  }
  await page.clock.setFixedTime(NOW);
  await page.goto('./');
  return { ctx, page, errors };
}

async function openCloud(page: Page) {
  const btn = page.getByRole('button', { name: /Sign in to my account|I already use cloud sync/ });
  if (await btn.count()) await btn.first().click();
  else {
    await page.goto('./#/more');
    await page.getByText('Cloud sync & sign in').click();
  }
}

async function signIn(page: Page, create = false) {
  await openCloud(page);
  if (create) await page.locator('.seg').getByRole('button', { name: 'Create login' }).click();
  await page.locator('input[type=email]').fill(EMAIL);
  await page.locator('input[type=password]').fill(PW);
  await page.locator('.sheet button.btn.primary').click();
}

/** The owner's setup (amounts in the app only — these are test values). */
async function setUp(page: Page) {
  await page.getByRole('button', { name: /set up from scratch|Get started/ }).click();
  await page.locator('input.input.num').fill('2000');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Tue', exact: true }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('input.input.num').fill('280');
  await page.locator('input[type=date]').fill('2026-12-16');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByPlaceholder('e.g. Student loan').fill('Student loan');
  const m = page.locator('input.input.num');
  await m.nth(0).fill('10000');
  await m.nth(1).fill('1000');
  await page.locator('input[type=date]').nth(0).fill('2026-11-16');
  await m.nth(2).fill('1000');
  await page.locator('input[type=date]').nth(1).fill('2026-12-16');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('input.input.num').fill('50');
  await page.locator('input[type=date]').fill('2026-12-17');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Open my dashboard' }).click();
  await expect(page.getByLabel('Safe to spend')).toBeVisible();
}

/** What a correct cloud copy looks like: one of everything. */
async function expectOneOfEverything() {
  await expect
    .poll(() => ({
      accounts: cloud.rows('accounts').length,
      schedules: cloud.rows('schedules').map((s) => s.tag).sort().join(','),
      loans: cloud.rows('loans').length,
      categories: cloud.rows('categories').length,
      settings: cloud.rows('settings').length,
    }))
    .toEqual({ accounts: 2, schedules: 'loan,rent,salary,savings', loans: 1, categories: 20, settings: 1 });
  // no two categories with the same name, no two automatic entries for the same day
  const names = cloud.rows('categories').map((c) => `${c.kind}:${c.name}`);
  expect(new Set(names).size).toBe(names.length);
  const occ = cloud.rows('transactions').filter((t) => t.schedule_id).map((t) => `${t.schedule_id}:${t.date}`);
  expect(new Set(occ).size).toBe(occ.length);
}

async function expectAppShowsOne(page: Page) {
  await page.goto('./#/plan?tab=loans');
  await expect(page.locator('.loan-card')).toHaveCount(1);
  await expect(page.locator('.loan-card')).toContainText('$9,000.00');
  await page.goto('./#/plan?tab=schedules');
  for (const n of ['Salary', 'Rent', 'Student loan', 'Joint savings']) await expect(page.locator('.lrow', { hasText: n })).toHaveCount(1);
  await page.goto('./#/home');
  await expect(page.locator('.hero-pill').first()).toContainText('$2,000.00');
}

test('second device signs in and gets the same data — nothing duplicated', async ({ browser }) => {
  const laptop = await device(browser, 'laptop');
  await signIn(laptop.page, true);
  await setUp(laptop.page);
  await expectOneOfEverything();

  const phone = await device(browser, 'phone');
  await expect(phone.page.getByRole('button', { name: 'Sign in to my account' })).toBeVisible();
  await signIn(phone.page);
  await expect(phone.page.getByLabel('Safe to spend')).toBeVisible(); // no setup screens: the cloud copy was loaded
  await expectAppShowsOne(phone.page);
  await expectOneOfEverything();

  // refresh both devices: still one of everything
  await phone.page.reload();
  await laptop.page.reload();
  await expectAppShowsOne(phone.page);
  await expectAppShowsOne(laptop.page);
  await expectOneOfEverything();

  // a change on the phone reaches the laptop
  await phone.page.getByRole('button', { name: 'Add transaction' }).first().click();
  await phone.page.getByRole('textbox', { name: 'Amount' }).fill('12.50');
  await phone.page.getByPlaceholder('e.g. Woolworths').fill('Coffee beans');
  await phone.page.getByRole('button', { name: 'Add expense' }).click();
  await expect.poll(() => cloud.rows('transactions').filter((t) => t.payee === 'Coffee beans').length).toBe(1);
  await laptop.page.reload();
  await laptop.page.goto('./#/activity');
  await expect(laptop.page.locator('.lrow', { hasText: 'Coffee beans' })).toHaveCount(1);
  expect([...laptop.errors, ...phone.errors]).toEqual([]);
  await laptop.ctx.close();
  await phone.ctx.close();
});

test('setting up again on a new device before signing in does not create a second copy', async ({ browser }) => {
  const laptop = await device(browser, 'laptop');
  await signIn(laptop.page, true);
  await setUp(laptop.page);
  await expectOneOfEverything();

  // the phone is set up from scratch first (the cause of the original duplicates), then signs in
  const phone = await device(browser, 'phone');
  await setUp(phone.page);
  await signIn(phone.page);
  await expect(phone.page.getByText(/nothing was added twice/)).toBeVisible();
  await expectOneOfEverything();
  await expectAppShowsOne(phone.page);
  await laptop.page.reload();
  await expectAppShowsOne(laptop.page);
  await laptop.ctx.close();
  await phone.ctx.close();
});

test('sign out, sign back in, reinstall, offline changes and automation — never duplicates', async ({ browser }) => {
  const laptop = await device(browser, 'laptop');
  await signIn(laptop.page, true);
  await setUp(laptop.page);
  await expectOneOfEverything();
  await laptop.ctx.close();

  // phone: sign in, sign out (data removed from the phone), sign back in
  const phone = await device(browser, 'phone');
  await signIn(phone.page);
  await expectAppShowsOne(phone.page);
  await phone.page.goto('./#/more');
  await phone.page.getByText('Cloud sync & sign in').click();
  await phone.page.getByRole('button', { name: 'Sign out on this device' }).click();
  await expect(phone.page.getByRole('button', { name: 'Sign in to my account' })).toBeVisible(); // nothing left on the phone
  await signIn(phone.page);
  await expectAppShowsOne(phone.page);
  await expectOneOfEverything();

  // offline on the phone: a change made offline uploads once when back online
  cloud.offline = true;
  await phone.ctx.setOffline(true);
  await phone.page.goto('./#/home');
  await phone.page.getByRole('button', { name: 'Add transaction' }).first().click();
  await phone.page.getByRole('textbox', { name: 'Amount' }).fill('7');
  await phone.page.getByPlaceholder('e.g. Woolworths').fill('Bakery');
  await phone.page.getByRole('button', { name: 'Add expense' }).click();
  await expect(phone.page.locator('.lrow, .hero-pill').first()).toBeVisible(); // app keeps working offline
  await phone.page.waitForTimeout(2500); // the upload attempt fails while offline
  await phone.page.close(); // app closed while offline
  cloud.offline = false;
  await phone.ctx.setOffline(false);
  const reopened = await phone.ctx.newPage();
  await reopened.clock.setFixedTime(NOW);
  await reopened.goto('./#/home'); // reopened later, online
  await expect.poll(() => cloud.rows('transactions').filter((t) => t.payee === 'Bakery').length, { timeout: 15000 }).toBe(1);
  await phone.ctx.close();

  // a week later, "reinstalled" (fresh phone storage): sign in → same data, automation adds each due entry once
  const again = await device(browser, 'phone');
  await again.page.clock.setFixedTime(new Date('2026-12-17T10:00:00+10:30'));
  await again.page.reload();
  await signIn(again.page);
  await expect(again.page.getByLabel('Safe to spend')).toBeVisible();
  await expect.poll(() => cloud.rows('transactions').filter((t) => t.schedule_id).length).toBeGreaterThan(0);
  await again.page.reload();
  await again.page.reload();
  await expectOneOfEverything();
  await again.page.goto('./#/activity');
  await expect(again.page.locator('.lrow', { hasText: 'Bakery' })).toHaveCount(1);
  await again.ctx.close();
});
