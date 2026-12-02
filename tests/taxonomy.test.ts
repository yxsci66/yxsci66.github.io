import test from 'node:test';
import assert from 'node:assert/strict';
import { categoryLabel, selectEngineeringPosts, featuredFirst } from '../src/lib/taxonomy.ts';

test('technical discovery preserves ordering and excludes nontechnical posts', () => {
  const posts = [{ id: 'life', data: { category: 'life' } }, { id: 'tech', data: { category: 'engineering' } }, { id: 'other', data: {} }];
  assert.deepEqual(selectEngineeringPosts(posts).map(post => post.id), ['tech']);
  assert.deepEqual(selectEngineeringPosts([{ id: 'x', data: { category: 'life' } }]), []);
});

test('category labels are readable without changing stable category URLs', () => {
  assert.equal(categoryLabel('engineering'), '技术与工程');
  assert.equal(categoryLabel('life'), '生活随笔');
  assert.equal(categoryLabel('其他'), '其他');
});

test('featured technical writing remains prioritized while preserving recency order within groups', () => {
  const entries = [{id:'new',data:{featured:false}},{id:'featured',data:{featured:true}},{id:'featured-old',data:{featured:true}},{id:'older',data:{featured:false}}];
  assert.deepEqual(featuredFirst(entries).map(entry => entry.id), ['featured','featured-old','new','older']);
});
