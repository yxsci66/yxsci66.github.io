import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve, sep } from 'node:path';
import { encryptProtectedArticle } from '../src/lib/protected-crypto.ts';

import { parseEnglishResumeSource, parseResumeSource } from '../src/lib/resume-dsl.ts';
import { prepareResumeDocument } from './cms/resume.ts';
import { sealOutput, verifyOutput } from './cms/audit.ts';

const workspace = resolve('.');
const cache = resolve('.cache');
mkdirSync(cache, { recursive: true });
const fixture = mkdtempSync(resolve(cache, 'editorial-check-'));
const id = '52de671f-f57b-449c-8a5d-090380c48043';
const baseEnv = { ...process.env };
for (const key of ['SITE_URL', 'HARLEN_CONTENT_ROOT', 'HARLEN_PRODUCTION', 'HARLEN_EDITORIAL_TEST_ID', 'HARLEN_EDITORIAL_EMPTY']) delete baseEnv[key];
const temp = resolve(cache, 'tmp');
mkdirSync(temp, { recursive: true });
Object.assign(baseEnv, { TEMP: temp, TMP: temp, TMPDIR: temp, PLAYWRIGHT_BROWSERS_PATH: baseEnv.PLAYWRIGHT_BROWSERS_PATH || resolve(cache, 'ms-playwright') });
assert.ok(process.env.npm_execpath, 'Run this script with pnpm test:editorial');
function run(args: string[], extra: Record<string, string> = {}) {
  const result = spawnSync(process.execPath, [process.env.npm_execpath!, ...args], { cwd: workspace, env: { ...baseEnv, ...extra }, stdio: 'inherit' });
  assert.equal(result.status, 0, `Editorial verification failed: ${args.join(' ')}`);
}
function post(visibility: string, marker: string) {
  return `---\ntitle: ${marker}\ndescription: ${marker}\npubDate: 2026-10-23\ncategory: ${marker}\ntags: [${marker}]\nvisibility: ${visibility}\ncommentsEnabled: true\n${visibility === 'unlisted' ? 'legacyPaths: [/editorial-unlisted-old/]\n' : ''}---\n${marker}\n`;
}
try {
  const mixed = resolve(fixture, 'mixed'), empty = resolve(fixture, 'empty');
  for (const root of [mixed, empty]) {
    mkdirSync(resolve(root, 'posts'), { recursive: true });
    mkdirSync(resolve(root, 'public'), { recursive: true });
    writeFileSync(resolve(root, 'posts/editorial-unlisted.md'), post('unlisted', 'unlisteddiscoverycanary20261023'), 'utf8');
  }
  for (const file of readdirSync(resolve(workspace, 'src/content/blog'))) {
    if (!file.endsWith('.md')) continue;
    let body = readFileSync(resolve(workspace, 'src/content/blog', file), 'utf8').replaceAll('/images/candy.webp', '/media/candy.webp');
    if (file === 'first-blog.md') body = body.replace(/^---\r?\n/, '---\narticleId: 08ff174d-dc2b-4a65-a0c2-1ec88b3249be\ncommentsEnabled: true\n');
    writeFileSync(resolve(mixed, 'posts', file), body, 'utf8');
  }
  mkdirSync(resolve(mixed, 'public/media'));
  cpSync(resolve(workspace, 'public/images/candy.webp'), resolve(mixed, 'public/media/candy.webp'));
  writeFileSync(resolve(mixed, 'posts/editorial-private.md'), post('private', 'private-source-canary'), 'utf8');
  writeFileSync(resolve(mixed, 'posts/editorial-password.md'), post('password', 'password-source-canary'), 'utf8');
  writeFileSync(resolve(mixed, 'protected.json'), JSON.stringify([{ id, payloadUrl: `/locked-assets/${id}.json` }]), 'utf8');
  mkdirSync(resolve(mixed, 'public/locked-assets'));
  const payload = await encryptProtectedArticle({ version: 1, id, title: 'Encrypted fixture', description: '', pubDate: '2026-10-23', tags: [], html: '<p>Fixture</p>', assets: [] }, 'editorial-fixture-password');
  writeFileSync(resolve(mixed, `public/locked-assets/${id}.json`), JSON.stringify(payload), 'utf8');
  writeFileSync(resolve(empty, 'protected.json'), '[]', 'utf8');
  const resumeKey = '样例导出口令🦉器';
  const resume = parseResumeSource([
    '---', 'resumeVersion: 1', 'publish: true', 'ownerPhone: "199-0000-0000"', 'publicName: Example Engineer', '---',
    '# 示例工程师 · Agent 全栈工程师', '', '[fixture@example.test](mailto:fixture@example.test)', '',
    '面向业务的 Agent 应用开发。' + '\\\n' + '[个人博客 · 在线简历](https://example.test/resume/)', '', '## 工作经历', '', '### 示例公司 · 2026.01 - 2026.11',
    '', '#### 营销 Agent', '', '- **工具设计。** 保障数据一致性。',
    '::: hidden', '- [HiddenEntryCanary](https://example.test/hidden-resume-entry)', ':::',
    '- 可见相邻条目。', '',
    '::: hidden', '#### HiddenProjectCanary', '- [HiddenProjectDetails](https://example.test/hidden-resume-project)',
    '- 龘字仅用于全文导出验收。', ':::',
    '', '## 教育经历', '', '示例大学 · 本科',
  ].join('\n'), { includeHidden: true });
  assert.ok(resume.publish);
  const output = resolve(workspace, 'dist');
  const preparedEnv = { HARLEN_PRODUCTION: '1', HARLEN_CONTENT_ROOT: mixed };
  await prepareResumeDocument(mixed, resume, resumeKey);
  run(['build'], preparedEnv);
  assert.ok(!readFileSync(resolve(output, 'resume/index.html'), 'utf8').includes('id="en"'), 'A resume without an English source does not publish an English view');
  assert.ok(!readFileSync(resolve(output, 'resume/owner/index.html'), 'utf8').includes('id="owner-english-data"'), 'A resume without an English source has no English export data');

  const english = parseEnglishResumeSource([
    '---', 'resumeVersion: 1', 'publish: true', 'exportName: Fixture(Harlan)', '---',
    '# Example Engineer · Agent Engineer', '', '[fixture@example.test](mailto:fixture@example.test)', '',
    'Agent development for business workflows.' + '\\\n' + '[Online Resume](https://example.test/resume/#en)', '',
    '## Work Experience', '', '### Example Company · 2026.01 - 2026.11',
    '', '#### Système Agent', '', '- Designed tools to keep data consistent.',
    '::: hidden', '- [EnglishHiddenEntryCanary](https://example.test/hidden-english-resume-entry)', ':::',
    '- A reviewed public achievement.', '',
    '::: hidden', '#### EnglishHiddenProjectCanary Ångström',
    '- [EnglishHiddenProjectDetails](https://example.test/hidden-english-resume-project)', ':::',
    '', '## Education', '', 'Example University · Bachelor of Engineering',
  ].join('\n'), resume);
  assert.ok(english?.fullDocument);
  const resumeForbidden = await prepareResumeDocument(mixed, resume, resumeKey, english);
  run(['build'], preparedEnv);
  assert.match(readFileSync(resolve(output, 'resume/index.html'), 'utf8'), /id="en"/);
  assert.match(readFileSync(resolve(output, 'resume/owner/index.html'), 'utf8'), /id="owner-english-data"/);
  const legacyEnglish = readFileSync(resolve(output, 'resume/en/index.html'), 'utf8');
  assert.match(legacyEnglish, /http-equiv="refresh"[^>]+\/resume\/#en/, 'The former English path must redirect to the fragment');
  assert.ok(!readFileSync(resolve(output, 'sitemap-0.xml'), 'utf8').includes('/resume/en/'), 'The redirect is not a separate indexed page');
  await sealOutput(output, [
    ...resumeForbidden, 'HiddenEntryCanary', 'HiddenProjectCanary', 'hidden-resume-entry', 'hidden-resume-project', '龘字仅用于全文导出验收',
    'Fixture(Harlan)', 'EnglishHiddenEntryCanary', 'EnglishHiddenProjectCanary', 'EnglishHiddenProjectDetails', 'Ångström',
    'hidden-english-resume-entry', 'hidden-english-resume-project',
  ]);
  await verifyOutput(output);
  run(['exec', 'playwright', 'test', 'tests/e2e/resume.spec.ts'], { HARLEN_RESUME_TEST_KEY: resumeKey });
  run(['exec', 'playwright', 'test', 'tests/e2e/editorial.spec.ts'], { HARLEN_EDITORIAL_TEST_ID: id });
  run(['build'], { HARLEN_PRODUCTION: '1', HARLEN_CONTENT_ROOT: empty });
  assert.ok(!readdirSync(output).includes('resume'));
  assert.ok(!readdirSync(output).includes('resume-assets'));
  run(['exec', 'playwright', 'test', 'tests/e2e/editorial-empty.spec.ts'], { HARLEN_EDITORIAL_EMPTY: '1' });
  console.log('Prepared publication isolation and protected mobile reading verified.');
} finally {
  // mkdtemp created this exact, bounded directory; it contains no links.
  if (fixture.startsWith(`${cache}${sep}editorial-check-`)) rmSync(fixture, { recursive: true, force: true });
  // Leave a normal development preview after both success and failure.
  run(['build']);
}
