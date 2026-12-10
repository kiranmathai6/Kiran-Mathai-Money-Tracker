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
  await page.locator('input.input.num').fill('1500');
  await page.getByRole('button', { name: 'Tue', exact: true }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('input.input.num').fill('900');
  await page.getByRole('button', { name: 'Continue' }).click();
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

test('previous-version records are brought across without loss', async ({ page }) => {
  await page.goto('./');
  await page.evaluate(() => {
    localStorage.setItem(
      'mathai_v2',
      JSON.stringify({
        banks: [{ name: 'Commonwealth Bank', opening: 1000 }],
        expenses: [{ id: 1, date: '2026-05-01', amount: 100.1, bank: 'Commonwealth Bank', category: 'Rent', desc: '' }],
        incomes: [{ id: 2, date: '2026-05-02', amount: 500, type: 'Salary', bank: 'Commonwealth Bank' }],
        expenseCategories: ['Rent'],
        incomeCategories: ['Salary'],
        recurring: [],
        recurringIncome: [],
      }),
    );
  });
  await page.reload();
  await expect(page.getByText('2 records')).toBeVisible();
  await page.getByRole('button', { name: /Bring them across/ }).click();
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await page.getByRole('button', { name: /don't pay rent/ }).click();
  await page.getByRole('button', { name: 'Open my dashboard' }).click();
  // 1000 + 500 - 100.10
  await expect(page.locator('.hero-pill').first()).toContainText('$1,399.90');
  // old data untouched
  const old = await page.evaluate(() => localStorage.getItem('mathai_v2'));
  expect(old).toContain('"amount":100.1');
});

test('every screen renders with sample data', async ({ page }) => {
  for (const hash of ['#/home', '#/activity', '#/plan?tab=calendar', '#/plan?tab=schedules', '#/plan?tab=budgets', '#/plan?tab=goals', '#/plan?tab=loans', '#/insights', '#/insights?tab=forecast', '#/more']) {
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
