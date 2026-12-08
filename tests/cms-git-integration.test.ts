import { prepareBatch, readBatch } from '../scripts/cms/batch.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { emptyState, runTransaction } from '../scripts/cms/transaction.ts';
import { persistCheckpoint, scanSources, syncIndexes, writeJson } from '../scripts/cms/repository.ts';

test('real Git checkpoint preserves a CMS save advancing private main during deployment', { skip: process.env.HARLEN_GIT_INTEGRATION !== '1' && !process.env.CI }, async () => {
  // Every repository and commit in this test is an isolated disposable fixture, never a project remote.
  const parent = fileURLToPath(new URL('../.cache/', import.meta.url));
  await mkdir(parent, { recursive: true });
  const root = await mkdtemp(path.join(parent, 'cms-git-test-'));
  const run = (cwd: string, args: string[]) => execFileSync('git', ['-c','user.name=Fixture','-c','user.email=fixture@example.invalid', ...args], { cwd, encoding: 'utf8', stdio: ['ignore','pipe','pipe'] }).trim();
  run(root, ['init','--bare','--initial-branch=main','remote.git']);
  run(root, ['clone',path.join(root,'remote.git'),'publisher']);
  const publisher = path.join(root,'publisher');
  await mkdir(path.join(publisher,'posts'));
  await mkdir(path.join(publisher,'media'));
  await mkdir(path.join(publisher,'releases'));
  await writeFile(path.join(publisher,'media','.gitkeep'), '');
  await writeFile(path.join(publisher,'releases','.gitkeep'), '');
  const id = '2438a7ae-9da9-4ef8-bd93-71fc641f112b';
  const post = path.join(publisher,'posts',`${id}.md`);
  await writeFile(post, `---\narticleId: ${id}\ntitle: Original\nvisibility: private\n---\nOriginal body`);
  const state = emptyState();
  state.resumeRevision = 'a'.repeat(40);
  state.resumeEnglishRevision = 'b'.repeat(40);
  await writeJson(path.join(publisher,'ledger','state.json'), state);
  run(publisher,['add','.']); run(publisher,['commit','-m','Fixture initial']); run(publisher,['push','origin','main']);
  run(root,['clone',path.join(root,'remote.git'),'cms']);
  const cms = path.join(root,'cms');
  await writeFile(path.join(cms,'posts',`${id}.md`), `---\narticleId: ${id}\ntitle: NEW SAVED DRAFT\nvisibility: private\n---\nIndependent draft`);
  await writeJson(path.join(cms, 'taxonomy', 'tags', 'new-tag.json'), { value: 'Fixture tag' });
  await mkdir(path.join(cms, 'resume'));
  await writeFile(path.join(cms, 'resume', 'resume-en.md'), 'Unpublished English edit');
  run(cms,['add','.']); run(cms,['commit','-m','Fixture CMS save']); run(cms,['push','origin','main']);
  state.requests['completed-request'] = 'completed';
  await persistCheckpoint(publisher,state);
  assert.match(await readFile(post,'utf8'), /NEW SAVED DRAFT/);
  const savedIndex = JSON.parse(await readFile(path.join(publisher, 'manage', id + '.json'), 'utf8'));
  assert.equal(savedIndex.title, 'NEW SAVED DRAFT');
  assert.equal(savedIndex.slug, 'new-saved-draft');
  assert.equal(savedIndex.online, false);
  assert.equal(savedIndex.currentSnapshot, '');
  assert.equal(JSON.parse(await readFile(path.join(publisher, 'taxonomy', 'tags', 'new-tag.json'), 'utf8')).value, 'Fixture tag');
  assert.equal(await readFile(path.join(publisher, 'resume', 'resume-en.md'), 'utf8'), 'Unpublished English edit');
  const remoteState = JSON.parse(run(root,['--git-dir',path.join(root,'remote.git'),'show','main:ledger/state.json']));
  assert.equal(remoteState.requests['completed-request'], 'completed');
  assert.equal(remoteState.resumeEnglishRevision, 'b'.repeat(40));
});

test('editorial source precondition follows the article and its referenced media', async () => {
  const parent = fileURLToPath(new URL('../.cache/', import.meta.url));
  await mkdir(parent, { recursive: true });
  const root = await mkdtemp(path.join(parent, 'cms-revision-test-'));
  const run = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], { cwd: root, stdio: 'pipe' });
  const commit = () => { run('add', '.'); run('commit', '-qm', 'Save fixture'); };
  const id = '2438a7ae-9da9-4ef8-bd93-71fc641f112b';
  const otherId = '3438a7ae-9da9-4ef8-bd93-71fc641f112b';
  await mkdir(path.join(root, 'posts'));
  await mkdir(path.join(root, 'media', 'legacy', 'images'), { recursive: true });
  const post = (articleId: string, body: string) => writeFile(path.join(root, 'posts', articleId + '.md'), '---\narticleId: ' + articleId + '\ntitle: Fixture\nvisibility: public\n---\n' + body);
  const body = '[Download](</media/current note.txt>)\n<img src="/images/legacy.png">\n<video poster="/media/poster.png"><source src="/media/demo.mp4"></video>';
  await post(id, body);
  await post(otherId, '[Unrelated](/media/other.txt)\n![](invalid-local-reference)');
  const current = path.join(root, 'media', 'current note.txt');
  const legacy = path.join(root, 'media', 'legacy', 'images', 'legacy.png');
  const video = path.join(root, 'media', 'demo.mp4');
  await writeFile(current, 'original');
  await writeFile(legacy, 'legacy');
  await writeFile(video, 'original video');
  await writeFile(path.join(root, 'media', 'poster.png'), 'poster');
  run('init', '-q');
  commit();
  const revisions = async () => new Map((await scanSources(root)).map(source => [source.id, source.sourceRevision]));
  const initial = await revisions();

  await writeFile(path.join(root, 'media', 'other.txt'), 'unrelated upload');
  commit();
  const uploaded = await revisions();
  assert.equal(uploaded.get(id), initial.get(id));
  assert.notEqual(uploaded.get(otherId), initial.get(otherId));

  const state = emptyState();
  const request = { requestId: 'fixture', operation: 'publish', articleId: id, expectedSequence: 0, expectedSource: initial.get(id) } as const;
  const hooks = { persist: async () => {}, createRelease: async () => 'a'.repeat(40), deploy: async () => 'success' as const };
  await runTransaction(state, request, { sourceRevision: uploaded.get(id)!, visibility: 'public', snapshot: 'fixture' }, hooks);
  assert.equal(state.requests.fixture, 'completed');

  for (const file of [current, legacy, video]) {
    const before = (await revisions()).get(id)!;
    await writeFile(file, 'changed');
    commit();
    const after = (await revisions()).get(id)!;
    assert.notEqual(after, before);
    await assert.rejects(runTransaction(emptyState(), { ...request, expectedSource: before }, { sourceRevision: after, visibility: 'public', snapshot: 'fixture' }, hooks), /Stale source precondition/);
  }

  const beforeRemoval = (await revisions()).get(id);
  run('rm', '-q', 'media/current note.txt');
  commit();
  const removed = await revisions();
  assert.notEqual(removed.get(id), beforeRemoval);
  await post(id, body + '\nUpdated article text');
  commit();
  assert.notEqual((await revisions()).get(id), removed.get(id));
});

test('access records link only to deployed password articles', async () => {
  const dir = fileURLToPath(new URL('../.cache/', import.meta.url));
  await mkdir(dir, { recursive: true });
  const root = await mkdtemp(path.join(dir, 'access-link-test-'));
  const id = '2438a7ae-9da9-4ef8-bd93-71fc641f112b';
  await writeJson(path.join(root, 'ledger', 'state.json'), emptyState());
  await mkdir(path.join(root, 'posts'));
  await writeFile(path.join(root, 'posts', id + '.md'), '---\narticleId: ' + id + '\ntitle: Fixture\nvisibility: password\n---\nBody');
  const state = emptyState();
  const article = { sequence: 1, snapshot: 'fixture-snapshot', visibility: 'password' as const, history: [] };
  const accessPath = path.join(root, 'access', id + '.json');
  const accessLink = async () => {
    await syncIndexes(root, state, false);
    return JSON.parse(await readFile(accessPath, 'utf8')).accessLink;
  };

  state.pending = { requestId: 'fixture', candidate: { articles: { [id]: article }, access: {} }, createdAt: '2026-12-05' };
  assert.equal(await accessLink(), '');
  delete state.pending;
  state.articles[id] = article;
  const url = 'https://yxsci66.github.io/locked/' + id + '/';
  assert.equal(await accessLink(), '[' + url + '](' + url + ')');
  state.articles[id].visibility = 'public';
  assert.equal(await accessLink(), '');
  state.articles[id].visibility = 'password';
  state.articles[id].snapshot = null;
  assert.equal(await accessLink(), '');
});

test('a saved batch is pinned to the indexed sources at its own save commit', async () => {
  const directory = fileURLToPath(new URL('../.cache/', import.meta.url));
  await mkdir(directory, { recursive: true });
  const root = await mkdtemp(path.join(directory, 'cms-batch-test-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
  const commit = () => { git('add', '.'); git('commit', '-qm', 'Fixture save'); return git('rev-parse', 'HEAD'); };
  const publicId = '2438a7ae-9da9-4ef8-bd93-71fc641f112b';
  const lockedId = '88a901d2-421b-47ae-aa12-7b552be690c1';
  const state = emptyState();
  await mkdir(path.join(root, 'posts'));
  const writePost = (id: string, visibility: string, body: string) => writeFile(path.join(root, 'posts', id + '.md'),
    ['---', 'articleId: ' + id, 'title: Fixture', 'description: Summary', 'pubDate: 2026-12-06', 'commentsEnabled: false',
      'visibility: ' + visibility, '---', body].join('\n'));
  git('init', '-q');
  await writePost(publicId, 'public', 'Public fixture');
  await writePost(lockedId, 'password', 'Restricted fixture');
  commit();
  await syncIndexes(root, state);
  commit();
  const batchPath = 'publication-batches/' + publicId + '.json';
  const batchFile = path.join(root, batchPath);
  const batch = { id: publicId, publicArticles: [publicId], passwordArticles: [lockedId] };
  await writeJson(batchFile, batch);
  const approved = commit();
  const prepared = await prepareBatch(root, state, approved, batchPath, ['fixture-override-93YZH']);
  assert.deepEqual(prepared.targets.map(target => [target.articleId, target.visibility]), [[publicId, 'public'], [lockedId, 'password']]);
  assert.equal(prepared.saved.get(lockedId)?.password, 'fixture-override-93YZH');

  await writePost(lockedId, 'password', 'Unreviewed edit');
  commit();
  await syncIndexes(root, state);
  const later = commit();
  await assert.rejects(prepareBatch(root, state, later, batchPath, []), /Stale batch source/);

  await writeJson(batchFile, { ...batch, publicArticles: [publicId, lockedId] });
  assert.throws(() => readBatch(root, commit(), batchPath), /duplicate article/);
});
