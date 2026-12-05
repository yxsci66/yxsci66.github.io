import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
const cms = await import('../scripts/cms/content.ts').catch(() => null);
const id = '2438a7ae-9da9-4ef8-bd93-71fc641f112b';
const raw = (visibility = 'public', body = 'Visible text') => `---\narticleId: ${id}\nslug: old-slug\ntitle: Original title\ndescription: Description\npubDate: 2022-06-20\nvisibility: ${visibility}\ntags: [life]\ncommentsEnabled: true\n---\n${body}\n`;
async function fixture() { const root = await mkdtemp(path.join(os.tmpdir(), 'cms-')); await mkdir(path.join(root, 'media')); return root; }

test('immutable snapshots pin media and prepared inputs only export explicit live snapshots', async () => {
  assert.ok(cms, 'content implementation must exist');
  const root = await fixture();
  await writeFile(path.join(root, 'media', 'memo.txt'), 'original attachment');
  const snapshot = await cms.createSnapshot(raw('unlisted', '[memo](/media/memo.txt)'), root);
  await writeFile(path.join(root, 'media', 'memo.txt'), 'unpublished replacement');
  const output = path.join(root, 'output');
  await cms.preparePublished([{ snapshot, visibility: 'unlisted' }], output);
  assert.equal(await readFile(path.join(output, 'public', 'media', 'memo.txt'), 'utf8'), 'original attachment');
  assert.match(await readFile(path.join(output, 'posts', 'old-slug.md'), 'utf8'), /visibility: unlisted/);
  assert.deepEqual(JSON.parse(await readFile(path.join(output, 'protected.json'), 'utf8')), []);
  const empty = path.join(root, 'empty');
  await cms.preparePublished([{ snapshot, visibility: 'private' }], empty);
  assert.deepEqual(await readdir(path.join(empty, 'posts')), []);
  assert.deepEqual(await readdir(path.join(empty, 'public')), []);
});

test('protected metadata and all media become encrypted assets and scripts are removed', async () => {
  assert.ok(cms);
  const root = await fixture();
  await writeFile(path.join(root, 'media', 'memo.txt'), 'SECRET_ATTACHMENT_CANARY');
  const snapshot = await cms.createSnapshot(raw('password', '[memo](/media/memo.txt) <script>SECRET_SCRIPT</script>'), root);
  const output = path.join(root, 'encrypted');
  await cms.preparePublished([{ snapshot, visibility: 'password', password: 'random-unique-test-password' }], output);
  const serialized = await readFile(path.join(output, 'public', 'locked-assets', `${id}.json`), 'utf8');
  assert.equal(serialized.includes('Original title'), false);
  const { decryptProtectedArticle } = await import('../src/lib/protected-crypto.ts');
  const article = await decryptProtectedArticle(JSON.parse(serialized), 'random-unique-test-password', id);
  assert.match(article.html, /harlen-asset:/);
  assert.doesNotMatch(article.html, /script|SECRET_SCRIPT|\/media\//);
  assert.equal(Buffer.from(article.assets[0].dataBase64, 'base64').toString(), 'SECRET_ATTACHMENT_CANARY');
  assert.deepEqual(await readdir(path.join(output, 'posts')), []);
});

test('public MP4 embeds pin their sources and posters, while protected articles reject MP4 attachments', async () => {
  assert.ok(cms);
  const root = await fixture();
  const video = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');
  const poster = Buffer.from('89504e470d0a1a0a', 'hex');
  await writeFile(path.join(root, 'media', 'demo.mp4'), video);
  await writeFile(path.join(root, 'media', 'poster.png'), poster);
  const snapshot = await cms.createSnapshot(raw('public', '<video poster="/media/poster.png"><source src="/media/demo.mp4"></video>'), root);
  const output = path.join(root, 'output');
  await cms.preparePublished([{ snapshot, visibility: 'public' }], output);
  const { copyPreparedAssets } = await import('../scripts/site-output.ts');
  const dist = path.join(root, 'dist');
  await mkdir(dist);
  copyPreparedAssets(output, dist);
  assert.deepEqual(await readFile(path.join(dist, 'media', 'demo.mp4')), video);
  assert.deepEqual(await readFile(path.join(dist, 'media', 'poster.png')), poster);
  await assert.rejects(() => cms.createSnapshot(raw('password', '[video](/media/demo.mp4)'), root), /Unsupported protected attachment/);
  await writeFile(path.join(root, 'media', 'demo.mp4'), '<html>');
  await assert.rejects(() => cms.createSnapshot(raw('public', '<video src="/media/demo.mp4"></video>'), root), /Media signature/);
});

test('public MP4 embeds pin the exact bytes of their local WebVTT tracks', async () => {
  assert.ok(cms);
  const root = await fixture();
  const captions = Buffer.from('\uFEFFWEBVTT\r\n\r\n00:00.000 --> 00:01.000\r\n中文字幕\r\n');
  await writeFile(path.join(root, 'media', 'demo.mp4'), Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex'));
  await writeFile(path.join(root, 'media', 'demo.zh.vtt'), captions);
  const body = '<video controls><source src="/media/demo.mp4" type="video/mp4"><track src="/media/demo.zh.vtt" kind="subtitles" srclang="zh-CN" label="简体中文"></video>';
  assert.deepEqual(cms.articleMediaPaths(body), ['media/demo.mp4', 'media/demo.zh.vtt']);
  const snapshot = await cms.createSnapshot(raw('public', body), root);
  const track = snapshot.media.find((item) => item.url === '/media/demo.zh.vtt');
  assert.ok(track);
  assert.equal(track.mime, 'text/vtt');
  assert.deepEqual(Buffer.from(track.dataBase64, 'base64'), captions);
  await writeFile(path.join(root, 'media', 'demo.zh.vtt'), 'WEBVTT\n\nUnpublished revision\n');

  const output = path.join(root, 'output');
  await cms.preparePublished([{ snapshot, visibility: 'public' }], output);
  const { copyPreparedAssets } = await import('../scripts/site-output.ts');
  const dist = path.join(root, 'dist');
  await mkdir(dist);
  copyPreparedAssets(output, dist);
  assert.deepEqual(await readFile(path.join(dist, 'media', 'demo.zh.vtt')), captions);
  assert.match(await readFile(path.join(output, 'posts', 'old-slug.md'), 'utf8'), /<track src="\/media\/demo\.zh\.vtt" kind="subtitles"/);
});

test('publishing local caption tracks requires a WebVTT file under the media path', async () => {
  assert.ok(cms);
  const root = await fixture();
  await writeFile(path.join(root, 'media', 'captions.txt'), 'plain text');
  for (const url of ['/captions.vtt', '/images/captions.vtt', '/media/../captions.vtt', '/media/captions.txt']) {
    await assert.rejects(() => cms.createSnapshot(raw('public', `<track src="${url}">`), root), /Media must use a private media path|Unsupported media type|Unsafe path/, url);
  }
});

test('publication rejects WebVTT with an invalid header or encoding', async () => {
  assert.ok(cms);
  const root = await fixture();
  const captionFile = path.join(root, 'media', 'demo.vtt');
  for (const malformed of ['<html>not captions</html>', 'WEBVTTwrong\n\n', 'WEBVTT invalid --> header\n\n', 'WEBVTT\n\n\x00', Buffer.concat([Buffer.from('WEBVTT\n\n'), Buffer.from([0xc3, 0x28])])]) {
    await writeFile(captionFile, malformed);
    await assert.rejects(() => cms.createSnapshot(raw('public', '<track src="/media/demo.vtt">'), root), /Media signature/);
  }
});

test('password publication rejects caption embeds and attachments, including on restore', async () => {
  assert.ok(cms);
  const root = await fixture();
  await writeFile(path.join(root, 'media', 'demo.vtt'), 'WEBVTT\n\n00:00.000 --> 00:01.000\nPrivate caption\n');
  const track = '<track src="/media/demo.vtt">';
  await assert.rejects(() => cms.createSnapshot(raw('password', track), root), /Unsupported protected embed/);
  await assert.rejects(() => cms.createSnapshot(raw('password', '[captions](/media/demo.vtt)'), root), /Unsupported protected attachment/);
  const snapshot = await cms.createSnapshot(raw('public', track), root);
  await assert.rejects(() => cms.preparePublished([{ snapshot, visibility: 'password', password: 'test-password' }], path.join(root, 'restored')), /Unsupported protected embed/);
});

test('private visibility exports no caption media or post', async () => {
  assert.ok(cms);
  const root = await fixture();
  await writeFile(path.join(root, 'media', 'demo.vtt'), 'WEBVTT\n\n00:00.000 --> 00:01.000\nPrivate caption\n');
  const snapshot = await cms.createSnapshot(raw('public', '<track src="/media/demo.vtt">'), root);
  assert.ok(snapshot.media.some((item) => item.url === '/media/demo.vtt'));
  const output = path.join(root, 'private');
  await cms.preparePublished([{ snapshot, visibility: 'private' }], output);
  assert.deepEqual(await readdir(path.join(output, 'posts')), []);
  assert.deepEqual(await readdir(path.join(output, 'public')), []);
});

test('protected export rejects missing/external media, executable attachments and public shared bytes', async () => {
  assert.ok(cms);
  const root = await fixture();
  await assert.rejects(() => cms.createSnapshot(raw('password', '![](https://tracker.invalid/a.png)'), root));
  await assert.rejects(() => cms.createSnapshot(raw('password', '[missing](/media/missing.pdf)'), root));
  await writeFile(path.join(root, 'media', 'evil.html'), '<script>alert(1)</script>');
  await assert.rejects(() => cms.createSnapshot(raw('password', '[evil](/media/evil.html)'), root));
  await writeFile(path.join(root, 'media', 'memo.txt'), 'same private bytes');
  const snapshot = await cms.createSnapshot(raw('password', '[file](/media/memo.txt)'), root);
  const publicSnap = structuredClone(snapshot); publicSnap.article.id = 'e9aaf193-7c0c-4329-91fe-cbfc17bca464'; publicSnap.article.slug = 'other';
  await assert.rejects(() => cms.preparePublished([{ snapshot, visibility: 'password', password: 'secret' }, { snapshot: publicSnap, visibility: 'public' }], path.join(root, 'unsafe')));
});
test('restoring a public snapshot as password content revalidates external attachment references', async () => {
  assert.ok(cms);
  const root = await fixture();
  const snapshot = await cms.createSnapshot(raw('public', '[external PDF](https://example.invalid/public.pdf)'), root);
  await assert.rejects(() => cms.preparePublished([{ snapshot, visibility: 'password', password: 'new-secret' }], path.join(root, 'restored')));
});
test('publishing an untagged article permits no tags but cannot change an established URL identity', async () => {
  assert.ok(cms);
  const root = await fixture();
  const snapshot = await cms.createSnapshot(raw().replace('tags: [life]\n', ''), root);
  assert.deepEqual(snapshot.article.metadata.tags, []);
  await assert.rejects(() => cms.createSnapshot(raw().replace('slug: old-slug', 'slug: renamed'), root, snapshot));
});
test('export audit media inventory permits a repository without any remaining media directory', async () => {
  const repository = await import('../scripts/cms/repository.ts');
  assert.equal(typeof repository.listPrivateMediaHashes, 'function');
  const root = await mkdtemp(path.join(os.tmpdir(), 'cms-empty-'));
  assert.deepEqual(await repository.listPrivateMediaHashes(root), []);
});

test('new articles get a title-based slug and retain it after publication', async () => {
  assert.ok(cms);
  const root = await fixture();
  const draft = raw().replace('slug: old-slug\n', '').replace('Original title', '你有志向吗？');
  const first = await cms.createSnapshot(draft, root);
  assert.equal(first.article.slug, 'ni-you-zhi-xiang-ma');
  assert.equal(first.article.metadata.slug, first.article.slug);
  const renamedDraft = draft.replace('你有志向吗？', 'New title');
  assert.equal((await cms.createSnapshot(renamedDraft, root, first)).article.slug, first.article.slug);
  const collision = await cms.createSnapshot(draft, root, undefined, new Set([first.article.slug]));
  assert.match(collision.article.slug, /^ni-you-zhi-xiang-ma-[a-z0-9-]+$/);
  await assert.rejects(() => cms.createSnapshot(draft.replace('title:', 'slug: restart\ntitle:'), root, first), /immutable/);
  await assert.rejects(() => cms.createSnapshot(raw(), root, undefined, new Set(['old-slug'])), /already in use/);
});

test('snapshot dates are exported as Shanghai calendar days after reading JSON', async () => {
  assert.ok(cms);
  const root = await fixture();
  const saved = raw('password').replace('pubDate: 2022-06-20\n', 'pubDate: 2022-06-20T17:30:00.000Z\nupdatedDate: 2022-06-22T00:00:00.000Z\n');
  const snapshot = JSON.parse(JSON.stringify(await cms.createSnapshot(saved, root)));
  const protectedArticle = cms.renderProtected(snapshot);
  assert.equal(protectedArticle.pubDate, '2022-06-21');
  assert.equal(protectedArticle.updatedDate, '2022-06-22');
  const out = path.join(root, 'prepared');
  await cms.preparePublished([{ snapshot, visibility: 'public' }], out);
  const markdown = await readFile(path.join(out, 'posts', 'old-slug.md'), 'utf8');
  assert.match(markdown, /^pubDate: ['"]?2022-06-21['"]?$/m);
  assert.match(markdown, /^updatedDate: ['"]?2022-06-22['"]?$/m);
});
