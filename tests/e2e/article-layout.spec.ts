import { expect, test } from '@playwright/test';

const articleUrl = '/blog/formatting-on-vscode/';

test('the article heading and tail share the reading column on desktop', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(articleUrl);

  const columns = await page.locator('.article-page').evaluate(article => {
    const bounds = (selector: string) => {
      const rect = article.querySelector(selector)?.getBoundingClientRect();
      if (!rect) throw new Error(`Missing ${selector}`);
      return { left: Math.round(rect.left), right: Math.round(rect.right) };
    };
    return {
      title: bounds('h1'),
      summary: bounds('.article-description'),
      body: bounds('.prose'),
      pagination: bounds('.post-pagination'),
      toc: bounds('.toc'),
    };
  });
  expect(columns.title.left).toBe(columns.body.left);
  expect(columns.summary).toEqual(columns.body);
  expect(columns.pagination).toEqual(columns.body);
  expect(columns.toc.left).toBeGreaterThan(columns.body.right);

  const directory = page.locator('.toc');
  await expect(directory).toHaveCSS('position', 'sticky');
  await expect(directory.getByRole('navigation', { name: '本文目录' })).toBeVisible();
  const startingTop = (await directory.boundingBox())!.y;
  await page.evaluate(() => window.scrollBy({ top: 540, behavior: 'instant' }));
  const scrolledTop = (await directory.boundingBox())!.y;
  expect(scrolledTop).toBeLessThan(startingTop);
  expect(scrolledTop).toBeGreaterThanOrEqual(0);
});

test('the mobile article directory starts collapsed and can jump to a heading', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(articleUrl);

  const directory = page.locator('.toc details');
  await expect(directory).toHaveJSProperty('open', false);
  await directory.locator('summary').press('Enter');
  await expect(directory).toHaveJSProperty('open', true);
  const firstChapter = directory.getByRole('link').first();
  const anchor = await firstChapter.getAttribute('href');
  await firstChapter.click();
  await expect.poll(() => decodeURIComponent(new URL(page.url()).hash)).toBe(anchor);

  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
});
