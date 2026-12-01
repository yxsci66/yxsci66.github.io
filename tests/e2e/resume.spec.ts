import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument, PDFName, PDFDict, PDFString } from 'pdf-lib';

const key = process.env.HARLEN_RESUME_TEST_KEY;
const phone = '199-0000-0000';

test.describe('prepared online resume and browser-local owner PDF', () => {
  test.skip(!key, 'Run against the prepared resume fixture with HARLEN_RESUME_TEST_KEY.');

  test('public page has contact email, no private phone or export control, and mobile layout fits', async ({ page }) => {
    await page.goto('/resume/');
    await expect(page.locator('.resume-heading h1')).toContainText('Example Engineer');
    expect(await page.content()).not.toContain('示例工程师');
    await expect(page.getByText('可见相邻条目。')).toBeVisible();
    expect(await page.content()).not.toMatch(/HiddenEntryCanary|HiddenProjectCanary/);
    await expect(page.locator('.resume-intro br + a')).toHaveAttribute('href', 'https://example.test/resume/');
    await expect(page.locator('.resume-heading h1')).toContainText('Agent 全栈工程师');
    await expect(page.getByRole('link', { name: 'fixture@example.test', exact: true })).toHaveAttribute('href', 'mailto:fixture@example.test');
    expect(await page.content()).not.toContain(phone);
    await expect(page.getByRole('button', { name: /导出|下载/ })).toHaveCount(0);
    await expect(page.locator('a[href="/resume/owner/"]')).toHaveCount(0);
    for (const width of [1280, 375]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
  });

  test('owner is inert without JavaScript and form serialization cannot expose its key', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ javaScriptEnabled: false, baseURL });
    try {
      const page = await context.newPage();
      await page.goto('/resume/owner/');
      await expect(page.getByLabel('导出密钥')).toBeDisabled();
      await expect(page.getByRole('button', { name: '解锁', exact: true })).toBeDisabled();
      expect(await page.evaluate(() => {
        const form = document.querySelector<HTMLFormElement>('#resume-unlock')!;
        const input = form.querySelector('input')!;
        input.disabled = false;
        input.value = 'synthetic-native-submit-canary';
        return [...new FormData(form).entries()];
      })).toEqual([]);
    } finally { await context.close(); }
  });

  test('wrong key reveals nothing; correct unlock downloads one-page selectable CJK PDF and relocks cleanly', async ({ page }) => {
    test.setTimeout(90000);
    const requests: { url: string; body: string | null }[] = [];
    page.on('request', request => requests.push({ url: request.url(), body: request.postData() }));
    await page.goto('/resume/owner/');
    await expect(page.locator('meta[name=robots]')).toHaveAttribute('content', 'noindex');
    await expect(page.getByRole('button', { name: '下载 PDF', exact: true })).toHaveCount(0);
    expect(await page.content()).not.toContain(phone);
    expect(requests.some(request => /\.ttf(?:$|\?)/.test(request.url))).toBe(false);
    const input = page.getByLabel('导出密钥');
    await input.fill('wrong-key');
    await page.getByRole('button', { name: '解锁', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('无法解锁');
    await expect(input).toHaveValue('');
    await expect(page.getByRole('button', { name: '下载 PDF', exact: true })).toHaveCount(0);
    expect(await page.content()).not.toContain(phone);

    await input.fill(key!);
    await page.getByRole('button', { name: '解锁', exact: true }).click();
    await expect(page.locator('.resume-contact')).toContainText(phone);
    await expect(input).toHaveValue('');
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: '下载 PDF', exact: true }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('示例工程师_Agent全栈工程师.pdf');
    const path = await download.path();
    expect(path).toBeTruthy();
    const pdf = await PDFDocument.load(await readFile(path!));
    expect(pdf.getAuthor()).toBe('示例工程师');
    expect(pdf.getPageCount()).toBe(1);
    expect(pdf.getPages()[0].getWidth()).toBeCloseTo(595.28, 1);
    expect(pdf.getPages()[0].getHeight()).toBeCloseTo(841.89, 1);
    // Embedded Type0 fonts must carry ToUnicode mappings for selectable CJK text.
    const fontResources = pdf.getPages()[0].node.Resources()!.lookup(PDFName.of('Font'), PDFDict);
    expect(fontResources.keys().length).toBeGreaterThan(0);
    for (const fontName of fontResources.keys()) {
      const font = fontResources.lookup(fontName, PDFDict);
      expect(font.has(PDFName.of('ToUnicode'))).toBe(true);
    }
    const annotations = pdf.getPages()[0].node.Annots()!;
    const links = annotations.asArray().map((entry) =>
      pdf.context.lookup(entry, PDFDict).lookup(PDFName.of('A'), PDFDict).lookup(PDFName.of('URI'), PDFString).decodeText());
    expect(links).toContain('https://example.test/resume/');
    expect(links.some((link) => link.includes('/hidden-resume-'))).toBe(false);
    expect(await page.evaluate(() => ({ local: Object.keys(localStorage), session: Object.keys(sessionStorage), query: location.search, hash: location.hash }))).toEqual({ local: [], session: [], query: '', hash: '' });
    for (const request of requests) {
      expect(request.url).not.toContain(key!);
      expect(request.url).not.toContain(phone);
      expect(request.body ?? '').not.toContain(key!);
      expect(request.body ?? '').not.toContain(phone);
    }

    await page.getByRole('button', { name: '重新锁定', exact: true }).click();
    await expect(page.getByRole('button', { name: '下载 PDF', exact: true })).toHaveCount(0);
    expect(await page.content()).not.toContain(phone);
    await expect(input).toBeVisible();
    await input.fill(key!);
    await page.getByRole('button', { name: '解锁', exact: true }).click();
    await expect(page.locator('.resume-contact')).toContainText(phone);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
    await expect(page.getByRole('button', { name: '下载 PDF', exact: true })).toHaveCount(0);
    expect(await page.content()).not.toContain(phone);
    await expect(input).toHaveValue('');
  });
});
