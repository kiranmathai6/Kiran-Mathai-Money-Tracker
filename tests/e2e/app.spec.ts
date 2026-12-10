import { test, expect, type Page } from '@playwright/test';

const errors: string[] = [];
test.beforeEach(async ({ page }) => {
  errors.length = 0;
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !/fonts\.g/.test(m.text()) && errors.push(m.text()));
});
test.afterEach(() => expect(errors, errors.join('\n')).toEqual([]));

async function onboard(page: Page) {
  await page.goto('./');
  await page.getByRole('button', { name: 'Get started' }).click();
  await page.locator('input.input.num').fill('2000');
  await page.getByRole('button', { name: 'Continue' }).click();
  // pay varies (default): no amount asked
  await expect(page.locator('input.input.num')).toHaveCount(0);
  await page.getByRole('button', { name: 'Tue', exact: true }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('input.input.num').fill('900');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'No loan / skip' }).click();
  await page.getByRole('button', { name: 'Skip', exact: true }).click();
  await expect(page.getByText("You're set")).toBeVisible();
  await page.getByRole('button', { name: 'Open my dashboard' }).click();
}

test('first-run setup → safe to spend, schedules, add an expense', async ({ page }) => {
  await onboard(page);
  await expect(page.getByLabel('Safe to spend')).toBeVisible();
  // rent due today (default date) is auto-recorded, so balance = 2000 - 900
  await expect(page.locator('.hero-pill').first()).toContainText('$1,100.00');

  // add an expense through the + button
  await page.getByRole('button', { name: 'Add transaction' }).first().click();
  await page.getByRole('textbox', { name: 'Amount' }).fill('42.50');
  await page.getByPlaceholder('e.g. Woolworths').fill('Woolworths');
  await page.getByRole('button', { name: 'Add expense' }).click();
  await expect(page.locator('.hero-pill').first()).toContainText('$1,057.50');

  // it appears in Activity, searchable
  await page.goto('./#/activity');
  await page.getByLabel('Search').fill('wool');
  await expect(page.locator('.lrow', { hasText: 'Woolworths' })).toBeVisible();

  // schedules exist and the rent is set aside / recorded
  await page.goto('./#/plan?tab=schedules');
  await expect(page.locator('.lrow', { hasText: 'Salary' })).toContainText('Every Tuesday');
  await expect(page.locator('.lrow', { hasText: 'Rent' })).toContainText('Fortnightly');

  // data survives a reload
  await page.reload();
  await expect(page.locator('.lrow', { hasText: 'Rent' })).toBeVisible();
});

test('every screen renders with sample data', async ({ page }) => {
  for (const hash of ['#/home', '#/activity', '#/plan?tab=calendar', '#/plan?tab=money', '#/plan?tab=schedules', '#/plan?tab=budgets', '#/plan?tab=goals', '#/plan?tab=loans', '#/insights', '#/insights?tab=forecast', '#/more']) {
    await page.goto('./?demo' + hash);
    await expect(page.locator('h1')).toBeVisible();
  }
  // period switcher
  await page.goto('./?demo#/insights');
  for (const p of ['Week', 'Fortnight', 'Year', 'Fin. year']) {
    await page.getByRole('button', { name: p, exact: true }).click();
    await expect(page.getByText('Where it went')).toBeVisible();
  }
  // no horizontal overflow on any screen
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test('skipping and confirming scheduled payments', async ({ page }) => {
  await page.goto('./?demo#/activity?filter=pending');
  const confirm = page.getByRole('button', { name: /Confirm \$/ }).first();
  await confirm.click();
  await expect(page.getByText('Nothing to confirm')).toBeVisible();
  await page.goto('./?demo#/home');
  await page.locator('.card', { hasText: 'Coming up' }).locator('.lrow').first().click();
  await page.getByRole('button', { name: 'Skip this one' }).click();
  await expect(page.locator('.toast')).toContainText('Skipped');
});

// The owner's real routine, with made-up amounts: variable weekly pay entered on payday,
// fortnightly rent, a fixed-total loan with a repayment already made, weekly joint savings.
test('payday prompt, fixed loan tracker and joint savings', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-10T10:00:00+10:30')); // Thursday
  await page.goto('./');
  await page.getByRole('button', { name: 'Get started' }).click();
  await page.locator('input.input.num').fill('2000');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Tue', exact: true }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  // rent: fortnightly from next Thursday
  await page.locator('input.input.num').fill('300');
  await page.locator('input[type=date]').fill('2026-12-17');
  await page.getByRole('button', { name: 'Continue' }).click();
  // loan: 5,000 total, 500 already repaid (not taken from the balance), 600 a month from the 20th
  await page.getByPlaceholder('e.g. Student loan').fill('Family loan');
  const money = page.locator('input.input.num');
  await money.nth(0).fill('5000');
  await money.nth(1).fill('500');
  await money.nth(2).fill('600');
  await page.locator('input[type=date]').nth(1).fill('2026-12-20');
  await page.getByRole('button', { name: 'Continue' }).click();
  // joint savings: 40 every Thursday, starting today
  await page.locator('input.input.num').fill('40');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Open my dashboard' }).click();

  // today's joint contribution is a savings transfer: balance 2000 − 40, not an expense
  await expect(page.locator('.hero-pill').first()).toContainText('$1,960.00');
  await expect(page.locator('.card', { hasText: "This week's plan" })).toContainText('Waiting for pay');

  // safe-to-spend horizons exist
  for (const h of ['Today', 'Fortnight', 'Month', 'Week']) await page.locator('.hero-tabs').getByRole('tab', { name: h }).click();

  // Tuesday: the app asks for the pay
  await page.clock.setFixedTime(new Date('2026-12-15T09:00:00+10:30'));
  await page.reload();
  await expect(page.getByText('It’s payday!')).toBeVisible();
  await page.getByLabel('Pay amount').fill('1000');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('It’s payday!')).toHaveCount(0);
  await expect(page.locator('.hero-pill').first()).toContainText('$2,960.00');
  await expect(page.locator('.card', { hasText: "This week's plan" })).toContainText('$1,000.00');

  // loan tracker: 10% repaid, 4,500 left, 8 repayments (7 × 600 + 300)
  await page.goto('./#/plan?tab=loans');
  const loan = page.locator('.loan-card');
  await expect(loan).toContainText('10%');
  await expect(loan).toContainText('$4,500.00');
  await expect(loan.locator('.loan-tiles')).toContainText('8');
  await expect(loan).toContainText('last $300.00');
  // an extra repayment shortens it
  await page.getByRole('button', { name: 'Extra repayment' }).click();
  await page.getByRole('textbox', { name: 'Amount' }).fill('600');
  await expect(page.getByText('1 repayment sooner')).toBeVisible();
  await page.getByRole('button', { name: 'Record repayment' }).click();
  await expect(loan).toContainText('$3,900.00');
  await expect(loan.locator('.loan-tiles')).toContainText('7');

  // joint savings: my contribution tracked separately
  await page.goto('./#/plan?tab=goals');
  await expect(page.locator('.joint-card')).toContainText("You've added");
  await expect(page.locator('.joint-card')).toContainText('$40.00');

  // money plan renders the weekly split
  await page.goto('./#/plan?tab=money');
  await expect(page.getByText('How your plan works.')).toBeVisible();
});

test('a mistaken entry can be deleted (with confirmation) and restored', async ({ page }) => {
  await onboard(page);
  await page.getByRole('button', { name: 'Add transaction' }).first().click();
  await page.getByRole('textbox', { name: 'Amount' }).fill('99');
  await page.getByPlaceholder('e.g. Woolworths').fill('Typo shop');
  await page.getByRole('button', { name: 'Add expense' }).click();
  await expect(page.locator('.hero-pill').first()).toContainText('$1,001.00');

  await page.goto('./#/activity');
  await page.locator('.lrow', { hasText: 'Typo shop' }).click();
  await page.getByRole('button', { name: 'Delete this entry' }).click();
  // first tap only asks — nothing is deleted yet
  await expect(page.getByRole('button', { name: 'Tap again to delete' })).toBeVisible();
  await page.getByRole('button', { name: 'Tap again to delete' }).click();
  await expect(page.locator('.lrow', { hasText: 'Typo shop' })).toHaveCount(0);

  await page.getByRole('button', { name: /Recently deleted/ }).click();
  await page.locator('.lrow', { hasText: 'Typo shop' }).getByRole('button', { name: 'Restore' }).click();
  await page.goto('./#/home');
  await expect(page.locator('.hero-pill').first()).toContainText('$1,001.00');
  await page.goto('./#/activity');
  await expect(page.locator('.lrow', { hasText: 'Typo shop' })).toBeVisible();
});

test('a pay-when-I-can debt (Splitwise) and a trip goal', async ({ page }) => {
  await onboard(page);
  await page.goto('./#/plan?tab=loans');
  await page.getByRole('button', { name: /Money I owe/ }).click();
  await expect(page.getByRole('tab', { name: 'Whenever I can', selected: true })).toBeVisible();
  await expect(page.getByText('Regular repayment')).toHaveCount(0);
  await page.locator('input.input.num').first().fill('300');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const card = page.locator('.loan-card', { hasText: 'Splitwise' });
  await expect(card).toContainText('$300.00');
  await expect(card).toContainText('Clear in 4 weeks');
  await card.getByRole('button', { name: 'Record a payment' }).click();
  await page.getByRole('textbox', { name: 'Amount' }).fill('120');
  await expect(page.getByText('$180.00 left after this')).toBeVisible();
  await page.getByRole('button', { name: 'Record repayment' }).click();
  await expect(card).toContainText('$180.00');
  await expect(card).toContainText('40%');
  // the payment comes out of the balance: 2000 - 900 rent - 120
  await page.goto('./#/home');
  await expect(page.locator('.hero-pill').first()).toContainText('$980.00');

  await page.goto('./#/plan?tab=goals');
  await page.getByRole('button', { name: 'Plan a trip' }).click();
  await page.locator('input.input.num').first().fill('600');
  await page.getByRole('button', { name: 'Save goal' }).or(page.getByRole('button', { name: 'Save', exact: true })).first().click();
  await expect(page.locator('.lrow', { hasText: 'Trip' })).toBeVisible();
});

test('hidden records from the old app are erased from the device when it opens', async ({ page }) => {
  await onboard(page);
  const before = await page.evaluate(() => {
    const db = JSON.parse(localStorage.getItem('mm_db_v2')!);
    const acc = db.accounts[0];
    db.accounts.push({ ...acc, id: 'legacy-acc-old-bank', name: 'Old bank', deleted: true });
    const base = { kind: 'expense', amount_cents: 1234, date: '2026-09-01', account_id: 'legacy-acc-old-bank', to_account_id: null, category_id: null, payee: 'Old record', note: '', status: 'confirmed', schedule_id: null, loan_id: null, import_ref: null, updated_at: new Date().toISOString() };
    db.transactions.push({ ...base, id: 'old-1', source: 'legacy', deleted: true });
    db.transactions.push({ ...base, id: 'mine', source: 'manual', deleted: false, account_id: acc.id, payee: 'Still here', date: '2026-12-01' });
    localStorage.setItem('mm_db_v2', JSON.stringify(db));
    return db.transactions.length;
  });
  await page.reload();
  await expect(page.getByLabel('Safe to spend')).toBeVisible();
  const after = await page.evaluate(() => {
    const db = JSON.parse(localStorage.getItem('mm_db_v2')!);
    return { ids: db.transactions.map((t: { id: string }) => t.id), oldAcc: db.accounts.some((a: { id: string }) => a.id.startsWith('legacy-acc-')) };
  });
  expect(after.ids).not.toContain('old-1');
  expect(after.ids).toContain('mine');
  expect(after.ids.length).toBe(before - 1);
  expect(after.oldAcc).toBe(false);
});
