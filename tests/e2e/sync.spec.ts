/**
 * Several devices, one login: the cloud is the single source of truth and nothing is ever created twice.
 * Uses a local stand-in for Supabase (tests/e2e/fake-supabase.ts) — no real data involved.
 */
import { test, expect, type Browser, type Page } from '@playwright/test';
import { FakeSupabase, totp } from './fake-supabase';

const PORT = 54400;
const cloud = new FakeSupabase();
const EMAIL = 'owner@example.test';
const PW = 'a-long-test-password';
const NOW = new Date('2026-12-10T10:00:00+10:30'); // a Thursday

test.describe.configure({ mode: 'serial' });
// only the desktop project runs these (each test opens its own phone + laptop), so only it starts the stand-in
test.beforeAll(async ({}, info) => {
  if (info.project.name === 'desktop') await cloud.start(PORT);
});
test.afterAll(async ({}, info) => {
  if (info.project.name === 'desktop') await cloud.stop();
});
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

/** The 6-digit step after the password: first time ever = set up the authenticator; after that = type its code. */
async function passCode(page: Page) {
  const setupKey = page.locator('.setup-key');
  const askCode = page.getByRole('heading', { name: 'Enter your code' });
  await expect(setupKey.or(askCode)).toBeVisible();
  const secret = (await setupKey.isVisible()) ? (await setupKey.innerText()).trim() : cloud.secretOf(EMAIL)!;
  await page.getByLabel('6-digit code').fill(totp(secret));
  await expect(page.getByLabel('6-digit code')).toHaveCount(0);
}

async function signIn(page: Page, create = false) {
  if (create && !cloud.secretOf(EMAIL) && ![...cloud.users.values()].some((u) => u.email === EMAIL)) cloud.addUser(EMAIL, PW);
  await openCloud(page);
  await page.locator('input[type=email]').fill(EMAIL);
  await page.locator('input[type=password]').fill(PW);
  await page.locator('.sheet button.btn.primary').click();
  await passCode(page);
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

test('phone and laptop used at the same time stay identical', async ({ browser }) => {
  const laptop = await device(browser, 'laptop');
  await signIn(laptop.page, true);
  await setUp(laptop.page);
  await expectOneOfEverything();
  const phone = await device(browser, 'phone');
  await signIn(phone.page);
  await expect(phone.page.getByLabel('Safe to spend')).toBeVisible();

  async function add(page: Page, payee: string, amount: string) {
    await page.goto('./#/home');
    await page.getByRole('button', { name: 'Add transaction' }).first().click();
    await page.getByRole('textbox', { name: 'Amount' }).fill(amount);
    await page.getByPlaceholder('e.g. Woolworths').fill(payee);
    await page.getByRole('button', { name: 'Add expense' }).click();
  }
  // both devices open, both add something at the same moment
  await Promise.all([add(phone.page, 'Lunch', '15'), add(laptop.page, 'Fuel', '60')]);
  await expect.poll(() => cloud.rows('transactions').filter((t) => ['Lunch', 'Fuel'].includes(t.payee)).length).toBe(2);

  // switching back to the app brings the other device's change in — no reload needed
  const refocus = (p: Page) => p.evaluate(() => window.dispatchEvent(new Event('focus')));
  await Promise.all([refocus(phone.page), refocus(laptop.page)]);
  for (const p of [phone.page, laptop.page]) {
    await p.goto('./#/activity');
    await expect(p.locator('.lrow', { hasText: 'Lunch' })).toHaveCount(1);
    await expect(p.locator('.lrow', { hasText: 'Fuel' })).toHaveCount(1);
  }

  // the laptop corrects the phone's entry a minute later; the phone shows the correction, not a copy
  await laptop.page.clock.setFixedTime(new Date(NOW.getTime() + 60_000));
  await laptop.page.locator('.lrow', { hasText: 'Lunch' }).click();
  await laptop.page.getByRole('textbox', { name: 'Amount' }).fill('18');
  await laptop.page.getByRole('button', { name: 'Save changes' }).click();
  await expect.poll(() => cloud.rows('transactions').find((t) => t.payee === 'Lunch')?.amount_cents).toBe(1800);
  await refocus(phone.page);
  await expect(phone.page.locator('.lrow', { hasText: 'Lunch' })).toHaveCount(1);
  await expect(phone.page.locator('.lrow', { hasText: 'Lunch' })).toContainText('$18.00');

  // same balances and safe-to-spend on both screens
  const figures = async (p: Page) => {
    await p.goto('./#/home');
    await expect(p.getByLabel('Safe to spend')).toBeVisible();
    return (await p.getByLabel('Safe to spend').innerText()).replace(/\s+/g, ' ');
  };
  const [a, b] = [await figures(phone.page), await figures(laptop.page)];
  expect(a).toContain('$1,922.00'); // $2,000 − $60 − $18
  expect(a).toBe(b);
  await expectOneOfEverything();
  expect([...laptop.errors, ...phone.errors]).toEqual([]);
  await laptop.ctx.close();
  await phone.ctx.close();
});

test('a Splitwise-style debt added on the phone reaches the cloud and the laptop', async ({ browser }) => {
  const laptop = await device(browser, 'laptop');
  await signIn(laptop.page, true);
  await setUp(laptop.page);
  await expectOneOfEverything();
  const phone = await device(browser, 'phone');
  await signIn(phone.page);
  await expect(phone.page.getByLabel('Safe to spend')).toBeVisible();

  await phone.page.goto('./#/plan?tab=loans');
  await phone.page.getByRole('button', { name: 'Money I owe (Splitwise)' }).click();
  await phone.page.locator('.sheet input.input.num').first().fill('755');
  await phone.page.locator('.sheet').getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => cloud.rows('loans').filter((l) => l.name === 'Splitwise').map((l) => l.total_cents)).toEqual([75500]);

  // record a part payment against it on the laptop
  await laptop.page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await laptop.page.goto('./#/plan?tab=loans');
  await expect(laptop.page.locator('.loan-card')).toHaveCount(2);
  const card = laptop.page.locator('.loan-card', { hasText: 'Splitwise' });
  await expect(card).toContainText('$755.00');
  await card.getByRole('button', { name: 'Record a payment' }).click();
  await laptop.page.locator('.sheet').getByRole('textbox', { name: 'Amount' }).first().fill('100');
  await laptop.page.getByRole('button', { name: 'Record repayment' }).click();
  await expect.poll(() => cloud.rows('transactions').filter((t) => t.payee?.startsWith('Splitwise')).map((t) => t.amount_cents)).toEqual([10000]);
  await laptop.page.goto('./#/plan?tab=loans');
  await expect(laptop.page.locator('.loan-card', { hasText: 'Splitwise' })).toContainText('$655.00');
  expect([...laptop.errors, ...phone.errors]).toEqual([]);
  await laptop.ctx.close();
  await phone.ctx.close();
});

test('two-step sign-in: a password alone gets nothing, the code does, and the device then stays signed in', async ({ browser }) => {
  const laptop = await device(browser, 'laptop');
  await signIn(laptop.page, true); // first time: sets up the authenticator
  await setUp(laptop.page);
  await expectOneOfEverything();
  expect(cloud.secretOf(EMAIL)).toBeTruthy();

  const phone = await device(browser, 'phone');
  await openCloud(phone.page);
  await expect(phone.page.getByRole('button', { name: 'Create login' })).toHaveCount(0); // sign-ups are off
  await phone.page.locator('input[type=email]').fill(EMAIL);
  await phone.page.locator('input[type=password]').fill(PW);
  await phone.page.locator('.sheet button.btn.primary').click();
  // password accepted, but nothing is shown or synced until the code is entered
  await expect(phone.page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
  await expect(phone.page.getByLabel('Safe to spend')).toHaveCount(0);
  await phone.page.getByLabel('6-digit code').fill('000000');
  await expect(phone.page.getByText(/That code didn’t work/)).toBeVisible();
  await expect(phone.page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
  await phone.page.waitForTimeout(2000);
  expect(cloud.writes.filter((w) => w.aal !== 'aal2')).toEqual([]); // the half-signed-in phone never wrote anything

  await phone.page.getByLabel('6-digit code').fill(totp(cloud.secretOf(EMAIL)!));
  await expect(phone.page.getByLabel('Safe to spend')).toBeVisible();
  await expectAppShowsOne(phone.page);

  // opening the app again later: straight in, no password, no code
  for (const p of [phone.page, laptop.page]) {
    await p.reload();
    await expect(p.getByLabel('Safe to spend')).toBeVisible();
    await expect(p.getByRole('heading', { name: 'Enter your code' })).toHaveCount(0);
  }
  await expectOneOfEverything();
  expect([...laptop.errors, ...phone.errors]).toEqual([]);
  await laptop.ctx.close();
  await phone.ctx.close();
});

test('Face ID / fingerprint lock: on when opened, after time away, with password + code as the fallback', async ({ browser }) => {
  const laptop = await device(browser, 'laptop');
  const page = laptop.page;
  const cdp = await laptop.ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  await signIn(page, true);
  // straight after setting up two-step sign-in, the lock is offered
  await expect(page.getByText('Unlock with Face ID or fingerprint?')).toBeVisible();
  await page.locator('.sheet').getByRole('button', { name: 'Turn on' }).click();
  await expect(page.getByText('Face ID / fingerprint lock is on')).toBeVisible();
  await setUp(page);

  // reopening: the lock asks first; a recognised face/finger opens the app
  await page.reload();
  await expect(page.getByLabel('Safe to spend')).toBeVisible();

  // not recognised: stays locked, nothing shown
  await cdp.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified: false });
  await page.reload();
  await expect(page.getByRole('dialog', { name: 'Mathai Money is locked' })).toBeVisible();
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.getByRole('dialog', { name: 'Mathai Money is locked' })).toBeVisible();
  await expect(page.getByLabel('Safe to spend')).toHaveCount(0);
  // fallback: password + code
  await page.getByRole('button', { name: 'Use my password instead' }).click();
  await page.locator('input[type=password]').fill(PW);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('6-digit code').fill(totp(cloud.secretOf(EMAIL)!));
  await expect(page.getByLabel('Safe to spend')).toBeVisible();

  // away for 6 minutes → locked again when coming back (finger not on the sensor yet, so it stays locked)
  const setVisibility = (v: 'hidden' | 'visible') =>
    page.evaluate((state) => {
      Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }, v);
  await setVisibility('hidden');
  await page.clock.setFixedTime(new Date(NOW.getTime() + 6 * 60_000));
  await setVisibility('visible');
  await expect(page.getByRole('dialog', { name: 'Mathai Money is locked' })).toBeVisible();
  await expect(page.getByLabel('Safe to spend')).toHaveCount(0);
  await cdp.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified: true });
  // the lock may already be asking (then it opens by itself); otherwise tap Unlock
  await page.getByRole('button', { name: 'Unlock' }).click({ timeout: 2000 }).catch(() => {});
  await expect(page.getByLabel('Safe to spend')).toBeVisible();

  // turning it off
  await page.goto('./#/more');
  await page.getByText('Security', { exact: true }).click();
  await expect(page.locator('.sheet')).toContainText('On ✓');
  await page.locator('.sheet').getByRole('button', { name: 'Turn off' }).click();
  await page.goto('./#/home');
  await page.reload();
  await expect(page.getByLabel('Safe to spend')).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Mathai Money is locked' })).toHaveCount(0);
  expect(laptop.errors).toEqual([]);
  await laptop.ctx.close();
});

test('if two-step sign-in is switched off in Supabase, the owner is never stuck', async ({ browser }) => {
  cloud.mfaDisabled = true;
  cloud.addUser(EMAIL, PW);
  const laptop = await device(browser, 'laptop');
  await openCloud(laptop.page);
  await laptop.page.locator('input[type=email]').fill(EMAIL);
  await laptop.page.locator('input[type=password]').fill(PW);
  await laptop.page.locator('.sheet button.btn.primary').click();
  await expect(laptop.page.getByText(/Two-step sign-in is switched off in your Supabase settings/)).toBeVisible();
  await laptop.page.getByRole('button', { name: 'Continue without it for now' }).click();
  await setUp(laptop.page);
  await expectOneOfEverything();
  await laptop.ctx.close();
});
