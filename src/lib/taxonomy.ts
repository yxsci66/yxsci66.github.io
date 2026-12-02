export function categoryLabel(category: string): string {
  if (category === 'engineering') return '技术与工程';
  if (category === 'life') return '生活随笔';
  return category;
}

export function selectEngineeringPosts<T extends { data: { category?: string } }>(posts: readonly T[]): T[] {
  return posts.filter(post => post.data.category === 'engineering');
}

export function featuredFirst<T extends { data: { featured?: boolean } }>(posts: readonly T[]): T[] {
  return [...posts.filter(post => post.data.featured), ...posts.filter(post => !post.data.featured)];
}
