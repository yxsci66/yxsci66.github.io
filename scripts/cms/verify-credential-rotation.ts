import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { isValidPassphrase } from '../../src/lib/passphrase.ts';
import { decryptProtectedArticle, type ProtectedEnvelope } from '../../src/lib/protected-crypto.ts';
import { decryptResumeOwner, type ResumeOwnerEnvelope } from '../../src/lib/resume-crypto.ts';
import { parseControl } from './control.ts';
import { git, readLedger } from './repository.ts';

const site = 'https://yxsci66.github.io';
const releaseTree = 'https://raw.githubusercontent.com/yxsci66/yxsci66.github.io';
const { ARTICLE_PASSWORD_DEFAULT: articlePassphrase, RESUME_EXPORT_KEY: resumePassphrase } = process.env;
delete process.env.ARTICLE_PASSWORD_DEFAULT;
delete process.env.RESUME_EXPORT_KEY;

class VerificationError extends Error {}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new VerificationError(message);
}

async function fetchReleaseBytes(url: string, expectedHash?: string): Promise<Buffer> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      const target = new URL(url);
      target.searchParams.set('verification', String(attempt));
      const response = await fetch(target, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(12_000) });
      if (response.ok) {
        const bytes = Buffer.from(await response.arrayBuffer());
        if (!expectedHash || createHash('sha256').update(bytes).digest('hex') === expectedHash) return bytes;
      }
    } catch {
      // CDN changes can take time to reach the runner.
    }
    if (attempt < 7) await delay(3_000);
  }
  throw new VerificationError('A deployed asset did not match the expected release.');
}

const mediaTypes: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json',
  ttf: 'font/ttf',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
};

async function verifyBrowser(
  release: string, articleRoutes: string[], articleKey: string, resumeKey: string,
  hasFullResume: boolean, liveAsset: (path: string, route?: string) => Promise<Buffer>,
) {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ acceptDownloads: true, serviceWorkers: 'block' });
    context.setDefaultTimeout(25_000);
    await context.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== site || request.method() !== 'GET') return route.abort();
      try {
        const routePath = decodeURIComponent(url.pathname.slice(1));
        const path = routePath.endsWith('/') ? routePath + 'index.html' : routePath;
        // Each resource actually executed by this browser must match the immutable release.
        // Strip browser query strings and never forward its headers to the public host.
        const body = await liveAsset(path, routePath);
        await route.fulfill({ status: 200, body, contentType: mediaTypes[path.split('.').at(-1) ?? ''] || 'application/octet-stream' });
      } catch {
        await route.abort();
      }
    });
    const page = await context.newPage();
    for (const route of articleRoutes) {
      await page.goto(`${site}/${route}?release=${release}`);
      await page.locator('#article-password:enabled').fill(articleKey);
      await page.getByRole('button', { name: '解锁阅读', exact: true }).click();
      const relock = page.getByRole('button', { name: '重新锁定', exact: true });
      await relock.waitFor({ timeout: 25_000 });
      await relock.click();
      await relock.waitFor({ state: 'hidden' });
    }
    await page.goto(`${site}/resume/owner/?release=${release}`);
    await page.locator('#owner-key:enabled').fill(resumeKey);
    await page.getByRole('button', { name: '解锁', exact: true }).click();
    const exportButton = page.getByRole('button', { name: '下载 PDF', exact: true });
    await exportButton.waitFor({ timeout: 25_000 });
    if (hasFullResume) await page.getByRole('switch', { name: '隐藏内容块', exact: true }).uncheck();
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 45_000 }),
      exportButton.click(),
    ]);
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of await download.createReadStream()) chunks.push(Buffer.from(chunk));
      const pdf = await PDFDocument.load(Buffer.concat(chunks));
      check(pdf.getPageCount() > 0, 'The live owner page produced an empty PDF.');
    } finally {
      await download.delete();
    }
    await page.getByRole('button', { name: '重新锁定', exact: true }).click();
    await exportButton.waitFor({ state: 'hidden', timeout: 10_000 });
  } catch {
    throw new VerificationError('The release-verified browser could not complete the article or resume checks.');
  } finally {
    await browser.close();
  }
}

async function main() {
  const root = process.env.HARLEN_PRIVATE_ROOT;
  const eventFile = process.env.GITHUB_EVENT_PATH;
  check(root && eventFile && process.env.GITHUB_ACTIONS === 'true'
    && process.env.GITHUB_REPOSITORY === 'yxsci66/harlan-blog-content'
    && process.env.GITHUB_REF === 'refs/heads/main', 'Live verification requires the private workflow.');
  check(isValidPassphrase(articlePassphrase) && isValidPassphrase(resumePassphrase), 'Both rotation passphrases are required.');
  const event = JSON.parse(await readFile(eventFile, 'utf8'));
  const state = await readLedger(root);
  const request = parseControl(JSON.parse(event.inputs?.payload ?? 'null'), undefined, id => state.requests[id] === 'completed');
  check(request.operation === 'rotate-default-passwords' && request.expectedReleaseSha && request.targets?.length === 3,
    'Expected an authenticated rotation request.');

  const release = state.rotationReleaseShas?.[request.requestId];
  check(release && /^[a-f0-9]{40}$/.test(release) && release !== request.expectedReleaseSha
    && release === state.onlineReleaseSha && !state.pending && state.requests[request.requestId] === 'completed',
  'The private ledger has not confirmed the rotation deployment.');
  const manifest = JSON.parse((await fetchReleaseBytes(`${releaseTree}/${release}/release-manifest.json`)).toString('utf8'));
  async function liveAsset(path: string, route = path) {
    const hash = manifest.files?.[path];
    check(manifest.version === 1 && typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash), 'Missing expected release digest.');
    return fetchReleaseBytes(`${site}/${route}?release=${release}`, hash);
  }

  const articleRoutes: string[] = [];
  for (const item of request.targets) {
    const { articleId, snapshot, accessBlob } = item;
    const live = state.articles[articleId];
    check(live?.snapshot === snapshot && live.visibility === 'password' && state.access[articleId] === articlePassphrase,
      'A migrated article no longer matches its approved snapshot or access record.');
    const previousRecord = JSON.parse(git(root, ['cat-file', 'blob', accessBlob]));
    const previousPassphrase: unknown = previousRecord.frontendPassword;
    check(previousRecord.articleId === articleId && typeof previousPassphrase === 'string'
      && previousPassphrase !== articlePassphrase, 'The prior access record does not match the rotation request.');
    const path = `locked-assets/${articleId}.json`;
    const previous = JSON.parse((await fetchReleaseBytes(`${releaseTree}/${request.expectedReleaseSha}/${path}`)).toString('utf8')) as ProtectedEnvelope;
    const claimed = JSON.parse((await liveAsset(path)).toString('utf8')) as ProtectedEnvelope;
    const previousArticle = await decryptProtectedArticle(previous, previousPassphrase, articleId);
    const currentArticle = await decryptProtectedArticle(claimed, articlePassphrase, articleId);
    check(JSON.stringify(previousArticle) === JSON.stringify(currentArticle), 'The article payload changed during rotation.');
    const oldStillWorks = await decryptProtectedArticle(claimed, previousPassphrase, articleId).then(() => true, () => false);
    check(!oldStillWorks, 'An old article passphrase still unlocks a live payload.');
    const route = `locked/${articleId}/`;
    const shell = (await liveAsset(`${route}index.html`, route)).toString('utf8');
    check(shell.includes(`data-payload-url="/${path}"`), 'A migrated article gate no longer points to its approved payload.');
    articleRoutes.push(route);
  }

  const ownerAsset = JSON.parse((await liveAsset('resume-assets/owner.json')).toString('utf8')) as
    { version: number; revision: string; owner: ResumeOwnerEnvelope };
  check(ownerAsset.version === 3 && ownerAsset.owner?.version === 3, 'The live resume does not use the passphrase envelope.');
  const owner = await decryptResumeOwner(ownerAsset.owner, resumePassphrase, ownerAsset.revision);
  await liveAsset('resume/owner/index.html', 'resume/owner/');
  await liveAsset('blog/behaviorlab-agent-architecture/index.html', 'blog/behaviorlab-agent-architecture/');
  await verifyBrowser(release, articleRoutes, articlePassphrase, resumePassphrase, Boolean(owner.full), liveAsset);
  console.log(`Verified release ${release}: three unchanged articles rotated, prior article passphrase rejected, and live resume PDF exported and relocked.`);
}

main().catch(error => {
  console.error(error instanceof VerificationError ? error.message : 'Live credential verification failed.');
  process.exitCode = 1;
});
