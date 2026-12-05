import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const control = await import('../scripts/cms/control.ts').catch(() => null);
const id = '2438a7ae-9da9-4ef8-bd93-71fc641f112b';

test('only an authenticated owner dispatch or owner rerun may rotate the group', () => {
  assert.ok(control);
  control.requireRotationActor('yxsci66', undefined);
  control.requireRotationActor('yxsci66', 'yxsci66');
  for (const [actor, rerunner] of [['another-writer', undefined], ['yxsci66', 'another-writer'], [undefined, 'yxsci66']]) {
    assert.throws(() => control!.requireRotationActor(actor, rerunner));
  }
});

test('default rotation accepts exactly three distinct locked access preconditions and no credential inputs', () => {
  assert.ok(control);
  const targets = ['1', '2', '3'].map((n) => ({
    articleId: n + id.slice(1), sequence: 2, snapshot: n.repeat(64), accessBlob: n.repeat(40),
  }));
  const root = { ...payload(), action: { name: 'rotate-default-passwords' }, context: { type: 'repo' },
    inputs: { expectedReleaseSha: 'a'.repeat(40), targets } };
  const request = control.parseControl(root);
  assert.deepEqual(request.targets, targets);
  assert.equal(request.expectedReleaseSha, root.inputs.expectedReleaseSha);
  const expired = { ...root, triggeredAt: '2020-01-01T00:00:00Z' };
  assert.throws(() => control!.parseControl(expired), /Expired/);
  const digest = createHash('sha256').update(JSON.stringify(expired)).digest('hex');
  assert.equal(control.parseControl(expired, undefined, (id) => id === digest).requestId, digest);
  assert.throws(() => control!.parseControl({ ...expired, inputs: { ...expired.inputs, expectedReleaseSha: 'b'.repeat(40) } },
    undefined, (id) => id === digest), /Expired/);
  for (const invalid of [
    { ...root, context: { type: 'entry' } },
    { ...root, inputs: { ...root.inputs, password: 'unexpected' } },
    { ...root, inputs: { ...root.inputs, expectedReleaseSha: 'bad' } },
    ...[targets.slice(1), [targets[0], targets[0], targets[2]],
      ...[{ accessBlob: 'bad' }, { snapshot: 'bad' }, { articleId: 'bad' }, { sequence: -1 }, { password: 'unexpected' }].map(
        (bad) => [targets[0], targets[1], { ...targets[2], ...bad }]),
    ].map((items) => ({ ...root, inputs: { ...root.inputs, targets: items } })),
  ]) assert.throws(() => control!.parseControl(invalid));
});
const payload = () => ({ action: { name: 'publish' }, source: 'pages-cms', repository: { owner: 'yxsci66', repo: 'harlan-blog-content', ref: 'main' }, triggeredAt: new Date().toISOString(), triggeredBy: { githubUsername: 'yxsci66' }, context: { type: 'entry', name: 'manage', path: `manage/${id}.json`, data: { content: { articleId: id, sequence: 2, sourceRevision: 'a'.repeat(64), body: 'UNTRUSTED_BODY' } } }, inputs: {} });
test('control requests bind owner, managed ID, saved precondition and never accept CMS body as source', () => {
  assert.ok(control, 'control parser must exist');
  const request = control.parseControl(payload());
  assert.equal(request.articleId, id);
  assert.equal(request.expectedSequence, 2);
  assert.equal(JSON.stringify(request).includes('UNTRUSTED_BODY'), false);
  const wrongPath = payload(); wrongPath.context.path = `posts/${id}.md`;
  assert.throws(() => control.parseControl(wrongPath));
  const stale = payload(); stale.triggeredAt = '2020-01-01T00:00:00Z';
  assert.throws(() => control.parseControl(stale));
  const stranger = payload(); stranger.triggeredBy.githubUsername = 'stranger';
  assert.throws(() => control.parseControl(stranger));
});
test('repository rebuild accepts the actual Pages CMS repo context without any article content', () => {
  assert.ok(control);
  const root = { ...payload(), action: { name: 'rebuild' }, context: { type: 'repo' } };
  assert.equal(control.parseControl(root).operation, 'rebuild');
});

test('apply-password has no credential input in the Pages CMS action', () => {
  assert.ok(control);
  const update = payload();
  update.action.name = 'apply-password';
  assert.equal(control.parseControl(update).operation, 'apply-password');
  update.inputs = { password: 'do-not-accept-password-via-action' };
  assert.throws(() => control.parseControl(update), /does not accept inputs/);
});

test('Pages CMS path-only password actions resolve the accepted management record', () => {
  assert.ok(control);
  const update = { ...payload(), action: { name: 'apply-password' }, context: { type: 'entry', name: 'manage', path: 'manage/' + id + '.json' } };
  const request = control.parseControl(update, (path) => {
    assert.equal(path, update.context.path);
    return { articleId: id, sequence: 4, sourceRevision: 'b'.repeat(64) };
  });
  assert.equal(request.articleId, id);
  assert.equal(request.expectedSequence, 4);
  assert.equal(request.expectedSource, 'b'.repeat(64));
  assert.throws(() => control.parseControl({ ...update, context: { ...update.context, path: 'posts/' + id + '.md' } },
    () => { throw new Error('unexpected record lookup'); }), /management record/);
  assert.throws(() => control.parseControl({ ...update, action: { name: 'publish' } }, () => ({
    articleId: id, sequence: 4, sourceRevision: 'b'.repeat(64),
  })));
});
