import test from 'node:test';
import assert from 'node:assert/strict';
const engine = await import('../scripts/cms/transaction.ts').catch(() => null);
const id = '2438a7ae-9da9-4ef8-bd93-71fc641f112b';
const baseRequest = { requestId: 'run-1', operation: 'publish' as const, articleId: id, expectedSequence: 0, expectedSource: 'source-A' };

test('the shared default accepts an eight-character passphrase while an override retains its 16-character minimum', async () => {
  assert.ok(engine);
  const saved = { sourceRevision: 'source-A', snapshot: 'snapshot-1', visibility: 'password' as const };
  const hooks = { persist: async () => {}, createRelease: async () => 'd'.repeat(40), deploy: async () => 'success' as const };
  const state = engine.emptyState();
  await assert.rejects(engine.runTransaction(state, baseRequest, saved, hooks, '1234567', 'default'));
  await assert.rejects(engine.runTransaction(state, baseRequest, saved, hooks, '12345678', 'override'));
  await engine.runTransaction(state, baseRequest, saved, hooks, '12345678', 'default');
  assert.equal(state.access[id], '12345678');
});

function rotationFixture() {
  const state = engine!.emptyState();
  state.onlineReleaseSha = 'a'.repeat(40);
  state.resumeRevision = 'b'.repeat(40);
  const oldPassword = 'previous-default-password';
  const newPassword = 'new-default';
  const targets = ['1', '2', '3'].map((n) => ({
    articleId: n + id.slice(1), sequence: 2, snapshot: n.repeat(64), accessBlob: n.repeat(40),
  }));
  const customId = '4' + id.slice(1);
  for (const target of [...targets, { articleId: customId, snapshot: '4'.repeat(64) }]) {
    state.articles[target.articleId] = { sequence: 2, snapshot: target.snapshot, visibility: 'password', history: [target.snapshot] };
    state.access[target.articleId] = target.articleId === customId ? 'per-article-password' : oldPassword;
  }
  const request = { requestId: 'batch', operation: 'rotate-default-passwords' as const, expectedReleaseSha: state.onlineReleaseSha, targets };
  const hooks = {
    persist: async () => {}, createRelease: async () => 'c'.repeat(40), deploy: async () => 'success' as const,
    readAccessRecord: (articleId: string) => ({ blob: targets.find((target) => target.articleId === articleId)!.accessBlob, password: oldPassword }),
  };
  return { state, request, hooks, customId, newPassword, oldPassword };
}

test('rotation commits one release for all selected live snapshots and preserves other access and the resume source', async () => {
  assert.ok(engine);
  const { state, request, hooks, customId, newPassword, oldPassword } = rotationFixture();
  const original = structuredClone(state);
  let builds = 0;
  await engine.runTransaction(state, request, undefined, { ...hooks, createRelease: async (candidate) => {
    builds++;
    assert.equal(candidate.resumeRevision, original.resumeRevision);
    for (const { articleId, sequence } of request.targets) {
      assert.deepEqual(candidate.articles[articleId], { ...original.articles[articleId], sequence: sequence + 1 });
      assert.equal(state.access[articleId], oldPassword);
      assert.equal(candidate.access[articleId], newPassword);
    }
    return 'c'.repeat(40);
  } }, newPassword, 'default');
  assert.equal(builds, 1);
  assert.deepEqual(state.articles[customId], original.articles[customId]);
  assert.equal(state.access[customId], original.access[customId]);
  assert.equal(state.onlineReleaseSha, 'c'.repeat(40));
  assert.deepEqual(state.rotationReleaseShas, { batch: 'c'.repeat(40) });
  const completed = structuredClone(state);
  await engine.runTransaction(state, request, undefined, {
    ...hooks, persist: async () => assert.fail('duplicate checkpoint'), createRelease: async () => assert.fail('duplicate release'),
    deploy: async () => assert.fail('duplicate deployment'),
  }, newPassword, 'default');
  assert.deepEqual(state, completed);
});

test('stale rotation preconditions, a mismatched credential and a repeated password are rejected before any checkpoint', async () => {
  assert.ok(engine);
  for (const precondition of ['release', 'sequence', 'snapshot', 'blob', 'private', 'withdrawn', 'group', 'ledger', 'same', 'missing-resume']) {
    const { state, request, hooks, newPassword, oldPassword } = rotationFixture();
    const target = request.targets[2];
    if (precondition === 'release') request.expectedReleaseSha = 'e'.repeat(40);
    if (precondition === 'sequence') target.sequence++;
    if (precondition === 'snapshot') target.snapshot = 'e'.repeat(64);
    if (precondition === 'blob') hooks.readAccessRecord = () => ({ blob: 'e'.repeat(40), password: oldPassword });
    if (precondition === 'private') state.articles[target.articleId].visibility = 'private';
    if (precondition === 'withdrawn') state.articles[target.articleId].snapshot = null;
    if (precondition === 'group' || precondition === 'ledger') state.access[target.articleId] = 'custom-credential';
    if (precondition === 'group') hooks.readAccessRecord = (articleId) => ({
      blob: request.targets.find((item) => item.articleId === articleId)!.accessBlob, password: state.access[articleId],
    });
    if (precondition === 'missing-resume') state.resumeRevision = null;
    const before = structuredClone(state);
    let persisted = false;
    await assert.rejects(engine.runTransaction(state, request, undefined, { ...hooks, persist: async () => { persisted = true; } },
      precondition === 'same' ? oldPassword : newPassword, 'default'));
    assert.equal(persisted, false, precondition);
    assert.deepEqual(state, before, precondition);
  }
});

test('failed rotation retains the live access group and a checkpointed deployment can reconcile exactly once', async () => {
  assert.ok(engine);
  for (const interrupted of [true, false]) {
    const { state, request, hooks, newPassword } = rotationFixture();
    const before = structuredClone(state);
    await assert.rejects(engine.runTransaction(state, request, undefined, {
      ...hooks, deploy: async () => { if (interrupted) throw new Error('interrupted'); return 'failure'; },
    }, newPassword, 'default'));
    assert.deepEqual(state.access, before.access);
    assert.equal(state.onlineReleaseSha, before.onlineReleaseSha);
    assert.equal(state.requests.batch, interrupted ? 'pending' : 'failed');
    assert.equal(state.rotationReleaseShas, undefined);
    if (interrupted) {
      assert.equal(state.pending?.releaseSha, 'c'.repeat(40));
      await engine.reconcilePending(state, hooks);
      assert.equal(state.requests.batch, 'completed');
      assert.deepEqual(state.rotationReleaseShas, { batch: 'c'.repeat(40) });
      for (const { articleId } of request.targets) assert.equal(state.access[articleId], newPassword);
    }
  }
});

test('manual saves are independent of online state; stale and repeated requests cannot publish', async () => {
  assert.ok(engine, 'transaction engine must exist');
  let state = engine.emptyState();
  const hooks = { persist: async (value: any) => { state = structuredClone(value); }, createRelease: async () => 'a'.repeat(40), deploy: async () => 'success' as const };
  await assert.rejects(() => engine.runTransaction(state, { ...baseRequest, expectedSource: 'old' }, { sourceRevision: 'source-A', snapshot: 'snapshot-1', visibility: 'public' }, hooks));
  assert.deepEqual(state.articles, {});
  await engine.runTransaction(state, baseRequest, { sourceRevision: 'source-A', snapshot: 'snapshot-1', visibility: 'public' }, hooks);
  assert.equal(state.articles[id].snapshot, 'snapshot-1');
  await assert.rejects(() => engine.runTransaction(state, baseRequest, { sourceRevision: 'new-draft', snapshot: 'snapshot-2', visibility: 'private' }, hooks));
  assert.equal(state.articles[id].snapshot, 'snapshot-1');
  await assert.rejects(() => engine.runTransaction(state, { ...baseRequest, requestId: 'run-2', expectedSource: 'new-draft' }, { sourceRevision: 'new-draft', snapshot: 'snapshot-2', visibility: 'private' }, hooks));
});

test('interrupted deployment reconciles exact pending release before applying a queued request', async () => {
  assert.ok(engine);
  let state = engine.emptyState();
  const hooks = { persist: async (value: any) => { state = structuredClone(value); }, createRelease: async () => 'b'.repeat(40), deploy: async () => { throw new Error('connection interrupted'); } };
  await assert.rejects(() => engine.runTransaction(state, baseRequest, { sourceRevision: 'source-A', snapshot: 'snapshot-1', visibility: 'public' }, hooks));
  assert.equal(state.pending?.releaseSha, 'b'.repeat(40));
  assert.equal(state.articles[id]?.snapshot, null);
  await engine.reconcilePending(state, { ...hooks, deploy: async () => 'success' as const });
  assert.equal(state.articles[id].snapshot, 'snapshot-1');
  assert.equal(state.pending, undefined);
  assert.equal(state.requests['run-1'], 'completed');
});

test('failed build keeps previous online version and restore/rotation preserve publication access semantics', async () => {
  assert.ok(engine);
  let state = engine.emptyState();
  state.articles[id] = { sequence: 0, snapshot: 'snapshot-older', visibility: 'password', history: ['snapshot-older'] };
  const hooks = { persist: async (value: any) => { state = structuredClone(value); }, createRelease: async () => 'c'.repeat(40), deploy: async () => 'success' as const };
  await engine.runTransaction(state, baseRequest, { sourceRevision: 'source-A', snapshot: 'snapshot-1', visibility: 'password' }, hooks);
  const password = state.access[id];
  assert.match(password, /^[A-Za-z0-9_-]{22}$/);
  const seq = state.articles[id].sequence;
  const next = { ...baseRequest, requestId: 'restore', operation: 'restore' as const, expectedSequence: seq, restoreSnapshot: 'snapshot-older' };
  await engine.runTransaction(state, next, { sourceRevision: 'source-A', snapshot: 'unpublished-draft', visibility: 'public' }, hooks);
  assert.equal(state.articles[id].snapshot, 'snapshot-older');
  assert.equal(state.articles[id].visibility, 'password');
  assert.equal(state.access[id], password);
  await assert.rejects(() => engine.runTransaction(state, { ...next, requestId: 'failed', operation: 'publish', expectedSequence: state.articles[id].sequence }, { sourceRevision: 'source-A', snapshot: 'new', visibility: 'public' }, { ...hooks, createRelease: async () => { throw new Error('build failed'); } }));
  assert.equal(state.articles[id].snapshot, 'snapshot-older');
  assert.equal(state.pending, undefined);
  await engine.runTransaction(state, { ...next, requestId: 'rotate', operation: 'rotate-password', expectedSequence: state.articles[id].sequence }, { sourceRevision: 'source-A', snapshot: 'unpublished-draft', visibility: 'private' }, hooks);
  assert.equal(state.articles[id].snapshot, 'snapshot-older');
  assert.notEqual(state.access[id], password);
});

test('resume releases retain article snapshots and only promote the resume after deployment succeeds', async () => {
  assert.ok(engine);
  const state = engine.emptyState();
  state.articles[id] = { sequence: 2, snapshot: 'existing-article', visibility: 'public', history: ['existing-article'] };
  const first = '1'.repeat(40);
  const second = '2'.repeat(40);
  const firstEnglish = '3'.repeat(40);
  const secondEnglish = '4'.repeat(40);
  const checkpoints: import('../scripts/cms/transaction.ts').Ledger[] = [];
  const options = {
    persist: async () => { checkpoints.push(structuredClone(state)); },
    createRelease: async (candidate: import('../scripts/cms/transaction.ts').Candidate) => {
      assert.equal(candidate.articles[id].snapshot, 'existing-article');
      return 'a'.repeat(40);
    },
    deploy: async () => 'success' as const,
  };
  await engine.runTransaction(state, { requestId: 'resume-1', operation: 'resume', resumeRevision: first, resumeEnglishRevision: firstEnglish }, undefined, options);
  assert.equal(state.resumeRevision, first);
  assert.equal(state.resumeEnglishRevision, firstEnglish);
  assert.equal(checkpoints[0].pending?.candidate.resumeEnglishRevision, firstEnglish);
  assert.equal(checkpoints[0].resumeEnglishRevision, undefined);
  await assert.rejects(engine.runTransaction(state, { requestId: 'resume-2', operation: 'resume', resumeRevision: second, resumeEnglishRevision: secondEnglish }, undefined,
    { ...options, deploy: async () => 'failure' as const }));
  assert.equal(state.resumeRevision, first);
  assert.equal(state.resumeEnglishRevision, firstEnglish);
  await engine.runTransaction(state, { requestId: 'articles-rebuild', operation: 'rebuild' }, undefined, {
    ...options,
    createRelease: async (candidate) => {
      assert.equal(candidate.resumeRevision, first);
      assert.equal(candidate.resumeEnglishRevision, firstEnglish);
      return 'b'.repeat(40);
    },
  });
  await engine.runTransaction(state, { requestId: 'resume-3', operation: 'resume', resumeRevision: null }, undefined, options);
  assert.equal(state.resumeRevision, null);
  assert.equal(state.resumeEnglishRevision, null);
  assert.equal(state.articles[id].snapshot, 'existing-article');
});

test('configured passwords apply to first password publication and update the live snapshot only', async () => {
  assert.ok(engine);
  const state = engine.emptyState();
  const hooks = { persist: async () => {}, createRelease: async () => 'd'.repeat(40), deploy: async () => 'success' as const };
  const saved = { sourceRevision: 'source-A', snapshot: 'snapshot-1', visibility: 'password' as const };
  const first = 'fixture-default-9VGJYE';
  const second = 'fixture-override-WVSC7';
  await engine.runTransaction(state, baseRequest, saved, hooks, first);
  assert.equal(state.access[id], first);
  const update = { ...baseRequest, requestId: 'apply', operation: 'apply-password' as const, expectedSequence: 1 };
  const unpublished = { ...saved, snapshot: 'unpublished', visibility: 'public' as const };
  await assert.rejects(engine.runTransaction(state, update, unpublished, hooks), /No article or default password is configured/);
  await assert.rejects(engine.runTransaction(state, update, unpublished, hooks, 'short'), /at least 16/);
  await engine.runTransaction(state, update, unpublished, hooks, second);
  assert.equal(state.access[id], second);
  assert.equal(state.articles[id].snapshot, 'snapshot-1');
  assert.equal(state.articles[id].visibility, 'password');
  assert.deepEqual(state.articles[id].history, ['snapshot-1']);
  await engine.runTransaction(state, { ...baseRequest, requestId: 'republish', expectedSequence: 2 }, saved, hooks, first);
  assert.equal(state.access[id], second);
  await assert.rejects(engine.runTransaction(state, { ...update, requestId: 'apply-failed', expectedSequence: 3 }, unpublished,
    { ...hooks, deploy: async () => 'failure' as const }, first));
  assert.equal(state.access[id], second);
});

test('a reviewed batch rejects any stale item before deploying and commits a valid set once', async () => {
  assert.ok(engine);
  const other = '88a901d2-421b-47ae-aa12-7b552be690c1';
  const state = engine.emptyState();
  const first = { sourceRevision: 'first-revision', snapshot: 'first', visibility: 'public' as const };
  const second = { sourceRevision: 'second-revision', snapshot: 'second', visibility: 'password' as const };
  const targets = [
    { articleId: id, expectedSequence: 0, expectedSource: first.sourceRevision, visibility: 'public' as const },
    { articleId: other, expectedSequence: 0, expectedSource: second.sourceRevision, visibility: 'password' as const },
  ];
  const batch = new Map<string, import('../scripts/cms/transaction.ts').BatchSavedItem>([[id, { source: first }], [other, { source: second, password: 'fixture-override-9PZ5' }]]);
  let builds = 0;
  let deploys = 0;
  const hooks = {
    persist: async () => {},
    createRelease: async () => { builds++; return 'a'.repeat(40); },
    deploy: async () => { deploys++; return 'success' as const; },
  };
  const request = { requestId: 'batch-1', operation: 'publish-batch' as const, batchPath: 'publication-batches/' + id + '.json' };
  await assert.rejects(engine.runTransaction(state, request, undefined, hooks, undefined, 'default', {
    targets: [targets[0], { ...targets[1], expectedSource: 'stale' }], saved: batch,
  }), /Stale source/);
  assert.deepEqual(state, engine.emptyState());
  assert.equal(builds, 0);
  assert.equal(deploys, 0);

  await engine.runTransaction(state, request, undefined, hooks, 'fixture-default-4MB1', 'default', { targets, saved: batch });
  assert.equal(builds, 1);
  assert.equal(deploys, 1);
  assert.equal(state.articles[id].snapshot, 'first');
  assert.equal(state.articles[other].visibility, 'password');
  assert.equal(state.access[other], 'fixture-override-9PZ5');

  const next = targets.map(target => ({ ...target, expectedSequence: 1 }));
  const online = structuredClone(state.articles);
  await assert.rejects(engine.runTransaction(state, { ...request, requestId: 'batch-failed' }, undefined,
    { ...hooks, createRelease: async () => { throw new Error('combined release failed'); } },
    undefined, 'default', { targets: next, saved: batch }), /combined release failed/);
  assert.deepEqual(state.articles, online);
  assert.equal(deploys, 1);
});
