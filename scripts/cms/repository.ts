import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { articleMediaPaths, digest, parseArticle, readSafe, requireValue, resolveArticleSlug, UUID } from './content.ts';
import type { Snapshot } from './content.ts';
import type { Ledger } from './transaction.ts';
import { site } from '../../src/config/site.ts';

export function git(root: string, args: string[], env = process.env): string {
  try { return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore','pipe','pipe'], env, maxBuffer: 80 * 1024 * 1024 }).trim(); }
  catch { throw new Error(`Git operation failed (${args[0]}); private details withheld`); }
}
export async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', 'utf8');
  await rename(temporary, file);
}
export async function readLedger(root: string): Promise<Ledger> {
  const state = JSON.parse(await readFile(path.join(root, 'ledger', 'state.json'), 'utf8')) as Ledger;
  requireValue(state.version === 1 && state.articles && state.requests && state.access, 'Invalid publication ledger');
  for (const candidate of [state, state.pending?.candidate]) {
    const resumeRevision = candidate?.resumeRevision;
    const englishRevision = candidate?.resumeEnglishRevision;
    for (const revision of [resumeRevision, englishRevision]) {
      requireValue(revision == null || (typeof revision === 'string' && /^[0-9a-f]{40}$/.test(revision)), 'Invalid resume ledger revision');
    }
    requireValue(!englishRevision || resumeRevision, 'An English resume requires a published Chinese resume');
  }
  for (const [id, record] of Object.entries(state.articles)) {
    requireValue(UUID.test(id) && Number.isSafeInteger(record.sequence) && record.sequence >= 0 && Array.isArray(record.history), 'Invalid ledger article');
    requireValue(['public','unlisted','password','private'].includes(record.visibility), 'Invalid ledger visibility');
  }
  return state;
}
export const snapshotPath = (root: string, id: string, hash: string): string => {
  requireValue(UUID.test(id) && /^[0-9a-f]{64}$/.test(hash), 'Invalid snapshot reference');
  return path.join(root, 'releases', 'articles', id, `${hash}.json`);
};
export async function storeSnapshot(root: string, snapshot: Snapshot): Promise<void> {
  const file = snapshotPath(root, snapshot.article.id, snapshot.hash);
  await mkdir(path.dirname(file), { recursive: true });
  const text = JSON.stringify(snapshot);
  try { await writeFile(file, text, { encoding: 'utf8', flag: 'wx' }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; requireValue(await readFile(file, 'utf8') === text, 'Immutable snapshot collision'); }
}
export async function loadSnapshot(root: string, id: string, hash: string): Promise<Snapshot> {
  const snapshot = JSON.parse(await readFile(snapshotPath(root, id, hash), 'utf8')) as Snapshot;
  requireValue(snapshot.version === 1 && snapshot.article.id === id && snapshot.hash === hash && digest(JSON.stringify({ article: snapshot.article, media: snapshot.media })) === hash, 'Snapshot integrity mismatch');
  for (const media of snapshot.media) requireValue(digest(Buffer.from(media.dataBase64, 'base64')) === media.sha256, 'Immutable media integrity mismatch');
  return snapshot;
}
export interface SourceRecord { id: string; raw: string; sourceBlob: string; sourceRevision: string; title: string; savedVisibility: unknown }
export async function scanSources(root: string, authoritative = true): Promise<SourceRecord[]> {
  const mediaEntries = new Map<string, string>();
  if (authoritative) {
    // NUL-delimited tree entries preserve exact path names, including spaces and Unicode.
    const tree = git(root, ['ls-tree', '-rtz', '--full-tree', 'HEAD', '--', 'media']);
    for (const entry of tree.split('\0').filter(Boolean)) {
      const separator = entry.indexOf('\t');
      requireValue(separator > 0, 'Invalid media tree entry');
      const relative = entry.slice(separator + 1);
      const identity = entry.slice(0, separator);
      if (relative === 'media') {
        requireValue(/^040000 tree [0-9a-f]{40}$/.test(identity), 'Media root must be a tracked directory');
      } else {
        mediaEntries.set(relative, identity);
      }
    }
  }
  const sources: SourceRecord[] = [];
  for (const file of (await readdir(path.join(root, 'posts'))).sort()) {
    requireValue(/^[0-9a-f-]{36}\.md$/.test(file), 'Posts must use immutable UUID filenames');
    const relative = `posts/${file}`;
    const raw = authoritative ? execFileSync('git', ['show', `HEAD:${relative}`], { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }) : await readFile(path.join(root, relative), 'utf8');
    const article = parseArticle(raw, false);
    requireValue(file === `${article.id}.md` && !sources.some((record) => record.id === article.id), 'Duplicate or mismatched article identity');
    const sourceBlob = createHash('sha1').update(`blob ${Buffer.byteLength(raw)}\0`).update(raw).digest('hex');
    const referencedMedia = authoritative
      ? articleMediaPaths(article.body).map((relative) => [relative, mediaEntries.get(relative) ?? null])
      : [];
    const sourceRevision = digest(JSON.stringify([sourceBlob, referencedMedia]));
    sources.push({ id: article.id, raw, sourceBlob, sourceRevision, title: String(article.metadata.title ?? ''), savedVisibility: article.metadata.visibility });
  }
  return sources;
}
export async function listPrivateMediaHashes(root: string): Promise<string[]> {
  const hashes: string[] = [];
  try { const info = await lstat(path.join(root,'media')); requireValue(info.isDirectory() && !info.isSymbolicLink(), 'Unsafe private media directory'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  async function walk(relative: string): Promise<void> {
    for (const item of await readdir(path.join(root,relative), { withFileTypes: true })) {
      if (item.name.startsWith('.')) continue;
      const name = `${relative}/${item.name}`;
      if (item.isDirectory()) await walk(name);
      else hashes.push(digest(await readSafe(root,name)));
    }
  }
  await walk('media');
  return hashes;
}
export async function loadEstablishedSlugs(root: string, state: Ledger): Promise<Map<string, string>> {
  const slugs = new Map<string, string>();
  for (const [id, article] of Object.entries(state.articles)) {
    if (article.history[0]) slugs.set(id, (await loadSnapshot(root, id, article.history[0])).article.slug);
  }
  return slugs;
}

export async function syncIndexes(root: string, state: Ledger, authoritative = true): Promise<void> {
  const establishedSlugs = await loadEstablishedSlugs(root, state);
  const reservedSlugs = new Set(establishedSlugs.values());
  for (const source of await scanSources(root, authoritative)) {
    const live = state.articles[source.id];
    let slug = establishedSlugs.get(source.id);
    if (slug === undefined) {
      const { metadata } = parseArticle(source.raw, false);
      try { slug = resolveArticleSlug(source.id, metadata.title, metadata.slug, { reservedSlugs }); }
      catch { slug = ''; }
    }
    await writeJson(path.join(root, 'manage', `${source.id}.json`), {
      articleId: source.id, title: source.title.slice(0, 500), slug, savedVisibility: source.savedVisibility, passwordSecretName: 'ARTICLE_PASSWORD_' + source.id.replaceAll('-', '_').toUpperCase(), sourceBlob: source.sourceBlob, sourceRevision: source.sourceRevision,
      sequence: live?.sequence ?? 0, online: Boolean(live?.snapshot), publishedVisibility: live?.visibility ?? 'private',
      currentSnapshot: live?.snapshot ?? '', snapshots: (live?.history ?? []).slice(-20), onlineReleaseSha: state.onlineReleaseSha ?? '',
      pending: state.pending?.candidate.articles[source.id]?.sequence !== undefined,
    });
    const accessUrl = live?.snapshot && live.visibility === 'password'
      ? new URL('/locked/' + source.id + '/', site.url).href
      : '';
    await writeJson(path.join(root, 'access', source.id + '.json'), {
      articleId: source.id,
      title: source.title,
      accessLink: accessUrl ? '[' + accessUrl + '](' + accessUrl + ')' : '',
      frontendPassword: state.access[source.id] ?? '',
      online: Boolean(live?.snapshot),
      visibility: live?.visibility ?? 'private',
    });
  }
}
export async function persistCheckpoint(root: string, state: Ledger): Promise<void> {
  const commit = async () => {
    await writeJson(path.join(root, 'ledger', 'state.json'), state);
    await syncIndexes(root, state);
    git(root, ['add', '--', 'ledger', 'manage', 'access', 'releases']);
    if (git(root, ['diff', '--cached', '--name-only'])) git(root, ['-c','user.name=Harlan editorial','-c','user.email=editorial@users.noreply.github.com','commit','-m','chore: editorial checkpoint [skip ci]']);
  };
  await commit();
  for (let attempt = 0; attempt < 5; attempt++) {
    git(root, ['fetch','origin','refs/heads/main']);
    const remote = git(root, ['rev-parse','FETCH_HEAD']);
    const base = git(root, ['merge-base','HEAD',remote]);
    const concurrent = git(root, ['diff','--name-only',base,remote]).split('\n').filter(Boolean);
    requireValue(concurrent.every((file) => /^(?:posts|media)\//.test(file) || /^taxonomy\/(?:categories|tags)\/[^/]+\.json$/.test(file) || /^publication-batches\/[a-f0-9-]+\.json$/i.test(file) || file === '.pages.yml' || file === 'resume/resume.md' || file === 'resume/resume-en.md'), 'Concurrent edits outside CMS source require manual reconciliation');
    if (git(root, ['rev-parse','HEAD']) !== remote) {
      try { git(root, ['-c','user.name=Harlan editorial','-c','user.email=editorial@users.noreply.github.com','rebase',remote]); }
      catch (error) { try { git(root, ['rebase','--abort']); } catch { /* No rebase may have started. */ } throw error; }
      // CMS may save while build/deploy runs. Retain those commits and index the newest saved source.
      await commit();
    }
    try { git(root, ['push','origin','HEAD:refs/heads/main']); return; }
    catch (error) { if (attempt === 4) throw error; }
  }
}
export function refreshCheckout(root: string): void {
  git(root, ['fetch','origin','refs/heads/main']);
  git(root, ['merge','--ff-only','FETCH_HEAD']);
}
