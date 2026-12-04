import { expect, test } from '@playwright/test';

test('the behavior review workbench opens from both project listings', async ({ page }) => {
  for (const route of ['/', '/projects/']) {
    await page.goto(route);
    const project = page.locator('.project-list article').filter({ hasText: '行为评审工作台' });
    const link = project.getByRole('link', { name: /行为评审工作台.*在线体验/ });
    await expect(link).toHaveAttribute('href', 'https://behavior-release-review.onrender.com/');
    await expect(link.getByText('在线体验', { exact: false })).toBeVisible();
    await expect(project).not.toContainText('开源');
  }
});

test('reader can discover an article and browse its taxonomy', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: "Harlan's World", exact: true })).toBeVisible();
  await expect(page.getByText('重度文青，搬砖码农', { exact: true }).first()).toBeVisible();
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '文章', exact: true }).click();
  await expect(page.getByRole('heading', { name: '文章', exact: true })).toBeVisible();
  await page.locator('.post-list h2 a').first().click();
  await expect(page.locator('article [data-pagefind-body]')).toBeVisible();
  await expect(page.locator('article time').first()).toBeVisible();
  await page.goto('/tags/');
  await expect(page.getByRole('heading', { name: '标签', exact: true })).toBeVisible();
  await page.locator('.taxonomy-list a').first().click();
  await expect(page.locator('.post-list article')).not.toHaveCount(0);
});

test('mobile menu supports keyboard navigation without horizontal overflow', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/');
  const menu = page.getByRole('button', { name: /导航/ });
  await menu.focus();
  await page.keyboard.press('Enter');
  await expect(menu).toHaveAttribute('aria-expanded', 'true');
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '关于', exact: true }).click();
  await expect(page.getByRole('heading', { name: '关于我', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('article code can be copied', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/blog/');
  const links = await page.locator('.post-list h2 a').evaluateAll(nodes => nodes.map(node => (node as HTMLAnchorElement).pathname));
  for (const link of links) {
    await page.goto(link);
    const button = page.getByRole('button', { name: '复制代码' }).first();
    if (await button.count()) {
      await button.click();
      await expect(button).toHaveText('已复制');
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      const original = await page.locator('.prose pre code').first().textContent();
      expect(copied.replace(/\r\n/g, '\n')).toBe(original?.replace(/\r\n/g, '\n'));
      return;
    }
  }
  throw new Error('Migrated articles should include their original code blocks');
});

test('search finds Chinese and English article text and reports no matches', async ({ page }) => {
  await page.goto('/search/');
  const input = page.getByRole('searchbox');
  await input.fill('快乐');
  await expect(page.locator('pagefind-results').getByRole('link', { name: '10种快乐', exact: true })).toBeVisible();
  await input.fill('vscode');
  const result = page.locator('pagefind-results').getByRole('link', { name: 'formatting on vscode', exact: true });
  await expect(result).toBeVisible();
  await result.click();
  await expect(page.getByRole('heading', { name: 'formatting on vscode', exact: true })).toBeVisible();
  await page.goto('/search/');
  await page.getByRole('searchbox').fill('zzzxxyy987654321');
  await expect(page.locator('pagefind-summary')).toContainText('未找到');
  await expect(page.locator('pagefind-results').getByRole('link')).toHaveCount(0);
});

test('404 stays out of search indexes and offers a working route home', async ({ page }) => {
  await page.goto('/404.html');
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);
  await expect(page.locator('meta[property="og:url"]')).toHaveCount(0);
  await page.getByRole('link', { name: '回到首页 →', exact: true }).click();
  await expect(page.getByRole('heading', { name: "Harlan's World", exact: true })).toBeVisible();
});

test('technical writing is easy to find on desktop and mobile', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/');
  const engineering = page.getByRole('heading', { name: '技术与工程', exact: true });
  const personal = page.getByRole('heading', { name: '生活随笔', exact: true });
  await expect(engineering).toBeVisible();
  await expect(personal).toBeVisible();
  expect(await engineering.evaluate((el) => el.getBoundingClientRect().top)).toBeLessThan(await personal.evaluate((el) => el.getBoundingClientRect().top));
  const engineeringPosts = page.locator('section').filter({ has: engineering }).locator('.post-list article');
  await expect(engineeringPosts.first().getByText('精选', { exact: true })).toBeVisible();
  await expect(engineeringPosts.first().getByRole('link', { name: 'formatting on vscode' })).toBeVisible();
  const latestOnHome = await engineeringPosts.locator('h2 a').evaluateAll(links => links.map(link => link.getAttribute('href')));
  await page.getByRole('link', { name: /全部技术文章/ }).click();
  await expect(page.getByRole('heading', { name: '技术与工程', exact: true })).toBeVisible();
  const categoryLinks = await page.locator('.post-list h2 a').evaluateAll(links => links.map(link => link.getAttribute('href')));
  const featuredUrl = '/blog/formatting-on-vscode/';
  expect(latestOnHome).toEqual([featuredUrl, ...categoryLinks.filter(link => link !== featuredUrl)].slice(0, 3));
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.goto('/blog/');
  await expect(page.getByRole('heading', { name: '技术与工程', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: '生活随笔', exact: true })).toBeVisible();
});
