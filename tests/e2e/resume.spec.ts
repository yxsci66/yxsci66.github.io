import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { decodePDFRawStream, PDFArray, PDFDocument, PDFName, PDFDict, PDFRawStream, PDFString } from 'pdf-lib';

const key = process.env.HARLEN_RESUME_TEST_KEY;
const phone = '199-0000-0000';

function pdfDrawsHeading(pdf: PDFDocument, heading: string): boolean {
  const decode = (stream: PDFRawStream) => new TextDecoder().decode(decodePDFRawStream(stream).decode());
  const unicode = Array.from(heading, (character) => character.charCodeAt(0).toString(16).padStart(4, '0'));
  return pdf.getPages().some((page) => {
    const contents = page.node.Contents();
    const streams = contents instanceof PDFArray ? contents.asArray().map((entry) => pdf.context.lookup(entry)) : [contents];
    const textOperators = streams.filter((entry) => entry instanceof PDFRawStream).map(decode).join('\n');
    const fonts = page.node.Resources()!.lookup(PDFName.of('Font'), PDFDict);
    return fonts.keys().some((name) => {
      const map = fonts.lookup(name, PDFDict).lookup(PDFName.of('ToUnicode'));
      if (!(map instanceof PDFRawStream)) return false;
      const glyphs = new Map(Array.from(decode(map).matchAll(/<([0-9a-f]{4})>\s+<([0-9a-f]{4})>/gi),
        ([, glyph, code]) => [code.toLowerCase(), glyph.toUpperCase()]));
      const encoded = unicode.map((code) => glyphs.get(code));
      return encoded.every(Boolean) && textOperators.includes(`<${encoded.join('')}> Tj`);
    });
  });
}

test.describe('prepared online resume and browser-local owner PDF', () => {
  test.skip(!key, 'Run against the prepared resume fixture with HARLEN_RESUME_TEST_KEY.');

  test('public page has contact email, no private phone or export control, and mobile layout fits', async ({ page }) => {
    await page.goto('/resume/');
    await expect(page.locator('.resume-heading h1')).toContainText('Example Engineer');
    await expect(page.getByRole('heading', { name: '工作经历', exact: true })).toBeVisible();
    expect(await page.content()).not.toContain('示例工程师');
    await expect(page.getByText('可见相邻条目。')).toBeVisible();
    expect(await page.content()).not.toMatch(/HiddenEntryCanary|HiddenProjectCanary/);
    await expect(page.locator('.resume-intro br + a')).toHaveAttribute('href', 'https://example.test/resume/');
    await expect(page.locator('.resume-heading h1')).toContainText('Agent 全栈工程师');
    await expect(page.getByRole('link', { name: 'fixture@example.test', exact: true })).toHaveAttribute('href', 'mailto:fixture@example.test');
    expect(await page.content()).not.toContain(phone);
    await expect(page.getByRole('button', { name: /导出|下载/ })).toHaveCount(0);
    await expect(page.locator('a[href="/resume/owner/"]')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'English', exact: true })).toHaveCount(0);
    for (const width of [1280, 375]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const intro = await page.locator('.resume-intro').boundingBox();
      const workHeading = await page.getByRole('heading', { name: '工作经历', exact: true }).boundingBox();
      expect(intro?.x).toBe(workHeading?.x);
      expect(intro?.width).toBe(workHeading?.width);
    }
  });

  test('owner is inert without JavaScript and form serialization cannot expose its key', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ javaScriptEnabled: false, baseURL });
    try {
      const page = await context.newPage();
      await page.goto('/resume/owner/');
      await expect(page.getByLabel('导出口令')).toBeDisabled();
      await expect(page.getByLabel('导出口令')).toHaveAttribute('maxlength', '512');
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

  test('the owner form rejects a mismatch between asset and envelope versions', async ({ page }) => {
    await page.route('**/resume-assets/owner.json?revision=*', async (route) => {
      const response = await route.fetch();
      const asset = await response.json();
      await route.fulfill({ response, json: { ...asset, version: 2 } });
    });
    await page.goto('/resume/owner/');
    const input = page.getByLabel('导出口令');
    await input.fill(key!);
    await page.getByRole('button', { name: '解锁', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('无法解锁');
    await expect(input).toHaveValue('');
    await expect(page.getByRole('button', { name: '下载 PDF', exact: true })).toHaveCount(0);
    expect(await page.content()).not.toContain(phone);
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
    const input = page.getByLabel('导出口令');
    await input.fill('wrong-key');
    await page.getByRole('button', { name: '解锁', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('无法解锁');
    await expect(input).toHaveValue('');
    await expect(page.getByRole('button', { name: '下载 PDF', exact: true })).toHaveCount(0);
    await expect(page.getByRole('switch', { name: '隐藏内容块', exact: true })).toHaveCount(0);
    expect(await page.content()).not.toContain(phone);

    await input.fill(` ${key!} `);
    await page.getByRole('button', { name: '解锁', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('无法解锁');
    await expect(input).toHaveValue('');
    await input.fill(key!);
    await page.getByRole('button', { name: '解锁', exact: true }).click();
    await expect(page.locator('.resume-contact')).toContainText(phone);
    await expect(page.getByRole('heading', { name: '主要工作经历', exact: true })).toBeVisible();
    await expect(input).toHaveValue('');
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: '下载 PDF', exact: true }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('示例工程师_Agent全栈工程师.pdf');
    const path = await download.path();
    expect(path).toBeTruthy();
    const pdf = await PDFDocument.load(await readFile(path!));
    expect(pdfDrawsHeading(pdf, '主要工作经历')).toBe(true);
    expect(pdfDrawsHeading(pdf, '工作经历')).toBe(false);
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

  test('English PDF unlocks with owner details and uses the public translation even when Chinese shows hidden content', async ({ page }) => {
    test.setTimeout(90000);
    const english = {
      name: 'Example Engineer', role: 'Agent Engineer', email: 'fixture@example.test',
      intro: [{ type: 'link', text: 'Online Resume', href: 'https://example.test/resume/#en' }],
      sections: [{ title: 'Work Experience', blocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'Reviewed public experience.' }] }] }],
    };
    // The editorial fixture's Chinese source intentionally has a different fingerprint
    // from the reviewed live translation. Supply only synthetic public client data here.
    await page.route('**/resume/owner/', async (route) => {
      const response = await route.fetch();
      const html = (await response.text()).replace('</body>', () =>
        `<script id="owner-english-data" type="application/json">${JSON.stringify(english)}</script></body>`);
      await route.fulfill({ response, body: html });
    });

    await page.goto('/resume/owner/');
    const downloadEnglish = page.getByRole('button', { name: '下载英文 PDF（公开经历）', exact: true });
    await expect(downloadEnglish).toHaveCount(0);
    const input = page.getByLabel('导出口令');
    const unlock = page.getByRole('button', { name: '解锁', exact: true });
    await input.fill('incorrect-export-key');
    await unlock.click();
    await expect(page.getByRole('status')).toContainText('无法解锁');
    await expect(downloadEnglish).toHaveCount(0);

    await input.fill(key!);
    await unlock.click();
    await expect(downloadEnglish).toBeVisible();
    await page.getByRole('switch', { name: '隐藏内容块', exact: true }).uncheck();
    await expect(page.getByRole('heading', { name: 'HiddenProjectCanary', exact: true })).toBeVisible();
    const downloadPromise = page.waitForEvent('download');
    await downloadEnglish.click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('示例工程师_Resume_EN.pdf');
    const pdf = await PDFDocument.load(await readFile((await download.path())!));
    expect(pdf.getAuthor()).toBe('示例工程师');
    expect(pdfDrawsHeading(pdf, 'Work Experience')).toBe(true);
    expect(pdfDrawsHeading(pdf, `  |  ${phone}`)).toBe(true);
    expect(pdfDrawsHeading(pdf, 'HiddenProjectCanary')).toBe(false);
    const links = pdf.getPages()[0].node.Annots()!.asArray().map(entry =>
      pdf.context.lookup(entry, PDFDict).lookup(PDFName.of('A'), PDFDict).lookup(PDFName.of('URI'), PDFString).decodeText());
    expect(links).toEqual(['mailto:fixture@example.test', 'https://example.test/resume/#en']);

    await page.getByRole('button', { name: '重新锁定', exact: true }).click();
    await expect(downloadEnglish).toHaveCount(0);
    await expect(input).toBeVisible();
    await input.fill(key!);
    await unlock.click();
    await expect(downloadEnglish).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
    await expect(downloadEnglish).toHaveCount(0);
  });

  test('hidden-block switch defaults to hiding and controls the preview and PDF export', async ({ page }) => {
    test.setTimeout(90000);
    await page.goto('/resume/owner/');
    const hide = page.getByRole('switch', { name: '隐藏内容块', exact: true });
    const hiddenProject = page.getByRole('heading', { name: 'HiddenProjectCanary', exact: true });
    const hiddenEntry = page.getByRole('link', { name: 'HiddenEntryCanary', exact: true });
    const filteredHeading = page.getByRole('heading', { name: '主要工作经历', exact: true });
    const fullHeading = page.getByRole('heading', { name: '工作经历', exact: true });
    const input = page.getByLabel('导出口令');
    const unlock = page.getByRole('button', { name: '解锁', exact: true });
    await expect(hide).toHaveCount(0);
    await input.fill(key!);
    await unlock.click();
    await expect(hide).toBeChecked({ timeout: 5000 });
    await expect(filteredHeading).toBeVisible();
    await expect(hiddenProject).toHaveCount(0);
    await expect(hiddenEntry).toHaveCount(0);

    await hide.click();
    await expect(hide).not.toBeChecked();
    await expect(fullHeading).toBeVisible();
    await expect(filteredHeading).toHaveCount(0);
    await expect(hiddenProject).toBeVisible();
    await expect(hiddenEntry).toBeVisible();
    await expect(page.getByText('龘字仅用于全文导出验收。')).toBeVisible();
    await expect(page.getByText('可见相邻条目。')).toBeVisible();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: '下载 PDF', exact: true }).click(),
    ]);
    const pdf = await PDFDocument.load(await readFile((await download.path())!));
    expect(pdfDrawsHeading(pdf, '工作经历')).toBe(true);
    expect(pdfDrawsHeading(pdf, '主要工作经历')).toBe(false);
    const links = pdf.getPages().flatMap((pdfPage) => (pdfPage.node.Annots()?.asArray() ?? []).map((entry) =>
      pdf.context.lookup(entry, PDFDict).lookup(PDFName.of('A'), PDFDict).lookup(PDFName.of('URI'), PDFString).decodeText()));
    expect(links).toEqual(expect.arrayContaining([
      'https://example.test/resume/', 'https://example.test/hidden-resume-entry', 'https://example.test/hidden-resume-project',
    ]));
    const unicodeMaps = pdf.getPages().flatMap((pdfPage) => {
      const fonts = pdfPage.node.Resources()!.lookup(PDFName.of('Font'), PDFDict);
      return fonts.keys().map((name) => {
        const font = fonts.lookup(name, PDFDict);
        const unicodeMap = font.lookup(PDFName.of('ToUnicode'));
        if (!(unicodeMap instanceof PDFRawStream)) throw new Error('Missing PDF Unicode map');
        return new TextDecoder().decode(decodePDFRawStream(unicodeMap).decode());
      });
    });
    expect(unicodeMaps.join('\n')).toMatch(/<9f98>/i);

    await hide.click();
    await expect(hide).toBeChecked();
    await expect(filteredHeading).toBeVisible();
    await expect(hiddenProject).toHaveCount(0);
    await expect(hiddenEntry).toHaveCount(0);
    await hide.click();
    await expect(hiddenProject).toBeVisible();
    await page.getByRole('button', { name: '重新锁定', exact: true }).click();
    await expect(hide).toHaveCount(0);
    await expect(hiddenProject).toHaveCount(0);
    await expect(hiddenEntry).toHaveCount(0);
    await input.fill(key!);
    await unlock.click();
    await expect(hide).toBeChecked();
    await expect(hiddenProject).toHaveCount(0);
  });
});
