import { randomBytes } from 'node:crypto';
import { requireValue, UUID } from './content.ts';
import type { Visibility } from './content.ts';
import { isValidPassphrase } from '../../src/lib/passphrase.ts';

export interface LiveArticle { sequence: number; snapshot: string | null; visibility: Visibility; history: string[] }
export interface Candidate {
  articles: Record<string, LiveArticle>;
  access: Record<string, string>;
  resumeRevision?: string | null;
  resumeEnglishRevision?: string | null;
}
export interface Pending { requestId: string; candidate: Candidate; createdAt: string; releaseSha?: string; rotation?: true }
export interface Ledger extends Candidate {
  version: 1; requests: Record<string, 'pending' | 'completed' | 'failed'>;
  pending?: Pending; onlineReleaseSha?: string; rotationReleaseShas?: Record<string, string>;
}
export interface RotationTarget { articleId: string; sequence: number; snapshot: string; accessBlob: string }
export type Operation = {
  requestId: string;
  resumeRevision?: string | null; resumeEnglishRevision?: string | null;
  articleId?: string; expectedSequence?: number; expectedSource?: string; restoreSnapshot?: string;
} & ({
  operation: 'rotate-default-passwords'; expectedReleaseSha: string; targets: RotationTarget[];
} | {
  operation: 'publish-batch'; batchPath: string;
  expectedReleaseSha?: never; targets?: never;
} | {
  operation: 'publish' | 'withdraw' | 'apply-password' | 'rotate-password' | 'restore' | 'rebuild' | 'resume';
  expectedReleaseSha?: never; targets?: never;
});
export interface SavedSource { sourceRevision: string; snapshot?: string; visibility: Visibility }
export interface BatchTarget {
  articleId: string;
  expectedSequence: number;
  expectedSource: string;
  visibility: Visibility;
}
export interface BatchSavedItem { source: SavedSource; password?: string }
export interface PreparedBatch { targets: BatchTarget[]; saved: ReadonlyMap<string, BatchSavedItem> }
export interface TransactionHooks {
  persist(state: Ledger): Promise<void>;
  createRelease(candidate: Candidate): Promise<string>;
  deploy(sha: string): Promise<'success' | 'failure'>;
  readAccessRecord?(articleId: string): { blob: string; password: string };
}
export const emptyState = (): Ledger => ({ version: 1, articles: {}, access: {}, requests: {} });

async function complete(state: Ledger, hooks: TransactionHooks, success: boolean): Promise<void> {
  const pending = state.pending!;
  if (success) {
    requireValue(pending.releaseSha && /^[0-9a-f]{40}$/.test(pending.releaseSha), 'Missing confirmed release SHA');
    state.articles = pending.candidate.articles;
    state.access = pending.candidate.access;
    if (pending.candidate.resumeRevision !== undefined) state.resumeRevision = pending.candidate.resumeRevision;
    if (pending.candidate.resumeEnglishRevision !== undefined) state.resumeEnglishRevision = pending.candidate.resumeEnglishRevision;
    state.onlineReleaseSha = pending.releaseSha;
    if (pending.rotation) {
      state.rotationReleaseShas ??= {};
      state.rotationReleaseShas[pending.requestId] = pending.releaseSha;
    }
  }
  state.requests[pending.requestId] = success ? 'completed' : 'failed';
  delete state.pending;
  await hooks.persist(state);
}

export async function reconcilePending(state: Ledger, hooks: TransactionHooks): Promise<void> {
  if (!state.pending) return;
  if (!state.pending.releaseSha) { await complete(state, hooks, false); return; }
  const result = await hooks.deploy(state.pending.releaseSha);
  await complete(state, hooks, result === 'success');
  requireValue(result === 'success', 'Previous deployment failed; online state retained');
}

export function validateRotationTargets(value: unknown): asserts value is RotationTarget[] {
  requireValue(Array.isArray(value) && value.length === 3, 'Exactly three rotation targets are required');
  const ids = new Set<string>();
  for (const target of value) {
    requireValue(target && typeof target === 'object' && Object.keys(target).sort().join(',') === 'accessBlob,articleId,sequence,snapshot'
      && typeof target.articleId === 'string' && UUID.test(target.articleId) && target.articleId === target.articleId.toLowerCase()
      && !ids.has(target.articleId) && Number.isSafeInteger(target.sequence) && target.sequence >= 0
      && typeof target.snapshot === 'string' && /^[0-9a-f]{64}$/.test(target.snapshot)
      && typeof target.accessBlob === 'string' && /^[0-9a-f]{40}$/.test(target.accessBlob), 'Invalid or duplicate rotation target');
    ids.add(target.articleId);
  }
}

function validateConfiguredPassword(password: string, kind: 'default' | 'override'): string {
  if (kind === 'default') {
    requireValue(isValidPassphrase(password), 'Default password must be 8–256 characters without surrounding whitespace or control characters');
    return password;
  }
  requireValue(password.length >= 16 && password.length <= 256 && password === password.trim() && !/[\x00-\x1f\x7f]/.test(password),
    'Configured password must be at least 16 and at most 256 characters, without surrounding whitespace or control characters');
  return password;
}

function applyPublishedSource(
  access: Candidate['access'], id: string, article: LiveArticle, source: SavedSource,
  password: string | undefined, kind: 'default' | 'override',
): void {
  requireValue(source.snapshot, 'Publish requires an immutable snapshot');
  article.snapshot = source.visibility === 'private' ? null : source.snapshot;
  article.visibility = source.visibility;
  if (!article.history.includes(source.snapshot)) article.history.push(source.snapshot);
  if (article.visibility === 'password' && !access[id]) {
    access[id] = password === undefined
      ? randomBytes(16).toString('base64url')
      : validateConfiguredPassword(password, kind);
  }
}

export async function runTransaction(
  state: Ledger,
  request: Operation,
  source: SavedSource | undefined,
  hooks: TransactionHooks,
  configuredPassword?: string,
  passwordKind: 'default' | 'override' = 'override',
  batch?: PreparedBatch,
): Promise<void> {
  requireValue(!state.pending, 'Reconcile pending deployment first');
  // A runner may restart after the deploy checkpoint but before its live verification step.
  if (request.operation === 'rotate-default-passwords' && state.requests[request.requestId] === 'completed') return;
  requireValue(/^[a-zA-Z0-9_-]{1,120}$/.test(request.requestId) && !state.requests[request.requestId], 'Duplicate or invalid request');
  const candidate = structuredClone<Candidate>({
    articles: state.articles,
    access: state.access,
    ...(state.resumeRevision === undefined ? {} : { resumeRevision: state.resumeRevision }),
    ...(state.resumeEnglishRevision === undefined ? {} : { resumeEnglishRevision: state.resumeEnglishRevision }),
  });
  if (request.operation === 'resume') {
    requireValue(request.resumeRevision === null || (typeof request.resumeRevision === 'string' && /^[0-9a-f]{40}$/.test(request.resumeRevision)), 'Invalid resume revision');
    const englishRevision = request.resumeEnglishRevision;
    requireValue(englishRevision == null || (typeof englishRevision === 'string' && /^[0-9a-f]{40}$/.test(englishRevision)), 'Invalid English resume revision');
    requireValue(!englishRevision || request.resumeRevision, 'An English resume requires a published Chinese resume');
    candidate.resumeRevision = request.resumeRevision;
    candidate.resumeEnglishRevision = englishRevision ?? null;
  } else if (request.operation === 'rotate-default-passwords') {
    requireValue(typeof request.expectedReleaseSha === 'string' && /^[0-9a-f]{40}$/.test(request.expectedReleaseSha)
      && state.onlineReleaseSha === request.expectedReleaseSha, 'Online release changed before rotation');
    requireValue(state.resumeRevision && /^[0-9a-f]{40}$/.test(state.resumeRevision), 'A published resume is required for this rotation');
    requireValue(passwordKind === 'default' && isValidPassphrase(configuredPassword), 'A valid new default passphrase is required');
    validateRotationTargets(request.targets);
    requireValue(hooks.readAccessRecord, 'Private access records required for rotation');
    const previousPassword = state.access[request.targets[0].articleId];
    requireValue(previousPassword && previousPassword !== configuredPassword, 'Default password must change');
    for (const target of request.targets) {
      const current = state.articles[target.articleId];
      requireValue(current?.visibility === 'password' && current.snapshot === target.snapshot
        && current.sequence === target.sequence && Number.isSafeInteger(current.sequence + 1), 'Rotation target changed before publication');
      const record = hooks.readAccessRecord(target.articleId);
      requireValue(record.blob === target.accessBlob && record.password === previousPassword
        && state.access[target.articleId] === previousPassword, 'Rotation access precondition failed');
      candidate.access[target.articleId] = configuredPassword;
      candidate.articles[target.articleId].sequence++;
    }
    // Consume all three sequences only after every target has passed its preconditions.
    for (const { articleId } of request.targets) state.articles[articleId].sequence = candidate.articles[articleId].sequence;
  } else if (request.operation === 'publish-batch') {
    requireValue(batch && batch.targets.length > 0 && batch.targets.length === batch.saved.size, 'Invalid prepared publication batch');
    const seen = new Set<string>();
    for (const target of batch.targets) {
      const id = target.articleId;
      requireValue(UUID.test(id) && !seen.has(id), 'Invalid or duplicate batch article ID');
      seen.add(id);
      const current = state.articles[id] ?? { sequence: 0, snapshot: null, visibility: 'private' as const, history: [] };
      const saved = batch.saved.get(id);
      requireValue(Number.isSafeInteger(current.sequence + 1) && target.expectedSequence === current.sequence, 'Stale batch operation sequence for ' + id);
      requireValue(saved && target.expectedSource === saved.source.sourceRevision, 'Stale source precondition for ' + id);
      requireValue(target.visibility === saved.source.visibility, 'Batch visibility changed for ' + id);
      const next = structuredClone<LiveArticle>(current);
      next.sequence++;
      applyPublishedSource(candidate.access, id, next, saved.source, saved.password ?? configuredPassword, saved.password ? 'override' : passwordKind);
      candidate.articles[id] = next;
    }
  } else if (request.operation !== 'rebuild') {
    const id = request.articleId!;
    requireValue(UUID.test(id), 'Invalid article ID');
    const current = state.articles[id] ?? { sequence: 0, snapshot: null, visibility: 'private', history: [] };
    requireValue(Number.isSafeInteger(request.expectedSequence) && request.expectedSequence === current.sequence, 'Stale operation sequence');
    requireValue(source && request.expectedSource === source.sourceRevision, 'Stale source precondition');
    const next: LiveArticle = structuredClone(current);
    next.sequence += 1;
    switch (request.operation) {
      case 'publish':
        applyPublishedSource(candidate.access, id, next, source, configuredPassword, passwordKind);
        break;
      case 'withdraw': next.snapshot = null; break;
      case 'apply-password':
        requireValue(next.snapshot && next.visibility === 'password', 'Only a published password article can apply a configured password');
        requireValue(configuredPassword !== undefined, 'No article or default password is configured');
        candidate.access[id] = validateConfiguredPassword(configuredPassword, passwordKind);
        break;
      case 'rotate-password':
        requireValue(next.snapshot && next.visibility === 'password', 'Only a published password article can rotate');
        candidate.access[id] = randomBytes(16).toString('base64url');
        break;
      case 'restore':
        requireValue(request.restoreSnapshot && current.snapshot, 'Restore requires an online article and a previous snapshot');
        requireValue(current.history.includes(request.restoreSnapshot), 'Restore snapshot was never published for this article');
        next.snapshot = request.restoreSnapshot;
        if (!next.history.includes(request.restoreSnapshot)) next.history.push(request.restoreSnapshot);
        break;
    }
    candidate.articles[id] = next;
    // Acceptance consumes the sequence even if build fails, preventing an old queued action replay.
    state.articles[id] = { ...current, sequence: next.sequence };
  }
  state.requests[request.requestId] = 'pending';
  state.pending = { requestId: request.requestId, candidate, createdAt: new Date().toISOString() };
  if (request.operation === 'rotate-default-passwords') state.pending.rotation = true;
  await hooks.persist(state);
  try {
    const sha = await hooks.createRelease(candidate);
    requireValue(/^[0-9a-f]{40}$/.test(sha), 'Invalid release SHA');
    state.pending.releaseSha = sha;
    // Must persist the SHA before the adapter pushes or dispatches any public deployment.
    await hooks.persist(state);
  } catch (error) {
    await complete(state, hooks, false);
    throw error;
  }
  await reconcilePending(state, hooks);
}
