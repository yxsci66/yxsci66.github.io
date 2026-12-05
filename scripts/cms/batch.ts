import { parseArticle, createSnapshot, requireValue, UUID } from './content.ts';
import type { Snapshot, Visibility } from './content.ts';
import { git, loadEstablishedSlugs, scanSources, storeSnapshot } from './repository.ts';
import type { BatchSavedItem, BatchTarget, Ledger, PreparedBatch } from './transaction.ts';

const groups = {
  publicArticles: 'public',
  unlistedArticles: 'unlisted',
  passwordArticles: 'password',
  privateArticles: 'private',
} as const;

const passwordSlots = 12;
type Selection = { articleId: string; visibility: Visibility };

export function readBatch(
  root: string, dispatch: string | undefined, batchPath: string,
): { targets: BatchTarget[]; passwordIds: string[] } {
  const id = batchPath.slice('publication-batches/'.length, -'.json'.length);
  requireValue(UUID.test(id) && batchPath === 'publication-batches/' + id + '.json', 'Invalid publication batch path');
  requireValue(dispatch && /^[0-9a-f]{40}$/.test(dispatch), 'Missing batch dispatch revision');
  git(root, ['merge-base', '--is-ancestor', dispatch, 'HEAD']);
  const reviewed = git(root, ['log', '-1', '--format=%H', dispatch, '--', batchPath]);
  requireValue(/^[0-9a-f]{40}$/.test(reviewed), 'Publication batch has not been saved');
  const data = JSON.parse(git(root, ['show', dispatch + ':' + batchPath]));
  requireValue(data?.id === id, 'Saved batch ID does not match its path');
  const selected: Selection[] = [];
  const seen = new Set<string>();
  for (const [field, visibility] of Object.entries(groups)) {
    const articles = data[field] ?? [];
    requireValue(Array.isArray(articles), 'Invalid selection for ' + visibility);
    for (const articleId of articles) {
      requireValue(typeof articleId === 'string' && UUID.test(articleId) && !seen.has(articleId),
        'Batch contains an invalid or duplicate article');
      seen.add(articleId);
      selected.push({ articleId, visibility });
    }
  }
  requireValue(selected.length > 0, 'Select at least one article');
  const passwordIds = selected.filter(x => x.visibility === 'password').map(x => x.articleId);
  requireValue(passwordIds.length <= passwordSlots, 'A batch may include up to 12 password-protected articles');

  const targets = selected.map(({ articleId, visibility }) => {
    const saved = JSON.parse(git(root, ['show', reviewed + ':manage/' + articleId + '.json']));
    requireValue(saved?.articleId === articleId && !saved.pending && Number.isSafeInteger(saved.sequence)
      && saved.sequence >= 0 && /^[0-9a-f]{64}$/.test(saved.sourceRevision), 'Saved management record is not ready for ' + articleId);
    requireValue(saved.savedVisibility === visibility, 'Confirmed visibility does not match the saved article for ' + articleId);
    return { articleId, visibility, expectedSequence: saved.sequence, expectedSource: saved.sourceRevision };
  });
  return { targets, passwordIds };
}

export function takeBatchPasswords(): (string | undefined)[] {
  return Array.from({ length: passwordSlots }, (_, index) => {
    const name = 'ARTICLE_PASSWORD_BATCH_' + index;
    const value = process.env[name] || undefined;
    delete process.env[name];
    return value;
  });
}

export async function prepareBatch(
  root: string, state: Ledger, dispatch: string | undefined, batchPath: string,
  passwords: (string | undefined)[],
): Promise<PreparedBatch> {
  const { targets, passwordIds } = readBatch(root, dispatch, batchPath);
  const byId = new Map((await scanSources(root)).map(source => [source.id, source]));
  const overrides = new Map(passwordIds.map((id, index) => [id, passwords[index]]));
  const established = await loadEstablishedSlugs(root, state);
  const reserved = new Set(established.values());
  const saved = new Map<string, BatchSavedItem>();
  const snapshots: Snapshot[] = [];
  for (const target of targets) {
    const id = target.articleId;
    const entry = byId.get(id);
    requireValue(entry && entry.sourceRevision === target.expectedSource, 'Stale batch source for ' + id);
    requireValue(target.expectedSequence === (state.articles[id]?.sequence ?? 0), 'Stale batch operation sequence for ' + id);
    requireValue(parseArticle(entry.raw, false).metadata.visibility === target.visibility, 'Batch visibility changed for ' + id);
    try {
      const slug = established.get(id);
      const snapshot = await createSnapshot(entry.raw, root, slug ? { article: { id, slug } } : undefined, reserved);
      snapshots.push(snapshot);
      reserved.add(snapshot.article.slug);
      saved.set(id, { source: { sourceRevision: entry.sourceRevision, visibility: target.visibility, snapshot: snapshot.hash }, password: overrides.get(id) });
    } catch (error) {
      throw new Error('Batch article ' + id + ': ' + (error instanceof Error ? error.message : 'could not be prepared'));
    }
  }
  for (const snapshot of snapshots) await storeSnapshot(root, snapshot);
  return { targets, saved };
}
