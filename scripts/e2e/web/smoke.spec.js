const { test, expect } = require('@playwright/test');

// A fresh browser context per test checks the actual browser storage and guards.
test('signed-out deep link is protected and Login can return Home', async ({
  page,
}) => {
  await page.goto('/profile');
  await expect(page.getByTestId('session-status')).toHaveText([
    'Not signed in',
  ]);
  await expect(page).toHaveURL(/\/$/);
  await page.getByTestId('sign-in-button').click();
  await expect(page.getByTestId('login-username')).toBeVisible();
  await page.getByTestId('auth-back').click();
  await expect(page.getByTestId('session-status')).toHaveText([
    'Not signed in',
  ]);
});

// @demo remove-block-start
async function signIn(page) {
  await page.goto('/login');
  await page.getByTestId('login-username').fill('emilys');
  await page.getByTestId('login-password').fill('emilyspass');
  await page.getByTestId('login-submit').click();
  // Route guards briefly mount a replacement Home before dismissing it.
  // Assert the final URL and exactly one matching status, without selecting
  // an arbitrary duplicate or failing during that transition.
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId('session-status')).toHaveText([
    'Signed in as Emily Johnson',
  ]);
}

test('Profile retry recovers without losing the cached user; logout protects the route', async ({
  page,
}) => {
  await signIn(page);
  // Fail the real browser request once, then let Retry use the local API.
  await page.route(
    '**/auth/me',
    async route => {
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: '{"message":"Service unavailable"}',
      });
    },
    { times: 1 }
  );
  await page.getByTestId('profile-button').click();
  await expect(page.getByTestId('profile-error')).toBeVisible();
  await expect(page.getByText('Emily Johnson', { exact: true })).toBeVisible();
  await page.getByTestId('profile-retry').click();
  await expect(page.getByText('Em Johnson', { exact: true })).toBeVisible();
  await expect(page.getByTestId('profile-error')).toBeHidden();
  await expect(page.getByTestId('profile-retry')).toBeHidden();
  await page.getByTestId('profile-logout').click();
  await expect(page.getByTestId('session-status')).toHaveText([
    'Not signed in',
  ]);
  await page.goto('/profile');
  await expect(page.getByTestId('session-status')).toHaveText([
    'Not signed in',
  ]);
});

test('a reload drops the memory token and clears the cached profile', async ({
  page,
}) => {
  await signIn(page);
  await page.reload();
  await expect(page.getByTestId('session-status')).toHaveText([
    'Not signed in',
  ]);
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('user_data')))
    .toBeNull();
  await page.goto('/profile');
  await expect(page.getByTestId('session-status')).toHaveText([
    'Not signed in',
  ]);
});
// @demo remove-block-end
