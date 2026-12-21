// Where AudiOptix shows installing (the shared offline suite tests the behavior itself): a row at the end
// of the Settings drawer, on a computer and on a phone.
import type { Page } from '@playwright/test';
import { expect, test } from './standards/fixtures.ts';

async function offerInstall(page: Page) {
  await page.evaluate(() => {
    const event = new Event('beforeinstallprompt', { cancelable: true }) as Event & {
      prompt: () => Promise<void>;
    };
    event.prompt = async () => {
      (window as unknown as { prompted: boolean }).prompted = true;
    };
    window.dispatchEvent(event);
  });
}

async function installFromSettings(page: Page) {
  await page.goto('./');
  await offerInstall(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const row = page.locator('.sp-body [data-install]');
  await row.scrollIntoViewIfNeeded();
  await expect(row).toBeVisible();
  await row.click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { prompted?: boolean }).prompted))
    .toBe(true);
  await expect(row).toBeHidden();
}

test('installing is a row at the end of the Settings drawer', async ({ page }) => {
  await installFromSettings(page);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('the Settings drawer has room and holds the install row', async ({ page }) => {
    await installFromSettings(page);
    const drawer = await page.locator('aside.side-panel:not(.left)').boundingBox();
    expect(drawer!.height).toBeGreaterThan(200);
  });
});
