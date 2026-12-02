import assert from 'node:assert/strict';
import test from 'node:test';
import { createRedirects } from '../src/lib/redirects.ts';

test('old Chinese and index.html aliases normalize to a single static directory', () => {
  assert.deepEqual(createRedirects([{ id: 'entry', data: { legacyPaths: ['/日记/index.html'] } }]).at(-1), { from: '/日记/', to: '/blog/entry/' });
});

test('duplicate aliases and unsafe paths fail rather than overwriting routes', () => {
  assert.throws(() => createRedirects([{ id: 'a', data: { legacyPaths: ['/same/', '/same/index.html'] } }]), /Duplicate/);
  for (const path of ['/../escape/', '//external.test/', '/a?b=1', '/a%2fb/']) {
    assert.throws(() => createRedirects([{ id: 'a', data: { legacyPaths: [path] } }]), /Invalid/);
  }
});

test('retired taxonomy links redirect only when their target category exists and the tag is no longer active', () => {
  const posts = [
    { id: 'a', data: { legacyPaths: [], category: 'engineering', tags: ['VS Code'], visibility: 'public' } },
    { id: 'b', data: { legacyPaths: [], category: 'life', tags: [], visibility: 'public' } },
  ];
  const redirects = createRedirects(posts);
  assert.deepEqual(redirects.find(r => r.from === '/tags/沙滩拾贝/'), { from: '/tags/沙滩拾贝/', to: '/categories/engineering/' });
  assert.deepEqual(redirects.find(r => r.from === '/categories/生活随笔/'), { from: '/categories/生活随笔/', to: '/categories/life/' });
  assert.deepEqual(redirects.find(r => r.from === '/tags/欲赋新词/'), { from: '/tags/欲赋新词/', to: '/categories/life/' });
  const stillActive = createRedirects([{ id: 'c', data: { legacyPaths: [], category: 'life', tags: ['欲赋新词'], visibility: 'public' } }]);
  assert.equal(stillActive.some(r => r.from === '/tags/欲赋新词/'), false);
  const privateOnly = createRedirects([{ id: 'd', data: { legacyPaths: [], category: 'life', tags: [], visibility: 'unlisted' } }]);
  assert.equal(privateOnly.some(r => r.from === '/tags/欲赋新词/'), false);
});
