import { digest, requireValue, UUID } from './content.ts';
import { validateRotationTargets } from './transaction.ts';
import type { Operation } from './transaction.ts';

export function requireRotationActor(actor: string | undefined, triggeringActor: string | undefined): void {
  requireValue(actor === 'yxsci66' && (triggeringActor === undefined || triggeringActor === 'yxsci66'),
    'Only the authenticated repository owner can dispatch or rerun a default rotation');
}

export function parseControl(
  payload: any,
  readManagementRecord?: (path: string) => unknown,
  isCompletedRotation?: (requestId: string) => boolean,
): Operation {
  requireValue(payload?.source === 'pages-cms' && payload.repository?.owner === 'yxsci66' && payload.repository?.repo === 'harlan-blog-content' && payload.repository?.ref === 'main', 'Unexpected control repository');
  requireValue(payload.triggeredBy?.githubUsername?.toLowerCase() === 'yxsci66', 'Only the repository owner can publish');
  const timestamp = Date.parse(payload.triggeredAt);
  const operation = payload.action?.name;
  requireValue(['publish','publish-batch','withdraw','apply-password','rotate-password','restore','rebuild','rotate-default-passwords'].includes(operation), 'Unknown editorial action');
  const requestId = digest(JSON.stringify(payload));
  const now = Date.now();
  const completedRotation = operation === 'rotate-default-passwords' && isCompletedRotation?.(requestId);
  requireValue(Number.isFinite(timestamp) && timestamp <= now + 5 * 60 * 1000
    && (timestamp >= now - 24 * 60 * 60 * 1000 || completedRotation), 'Expired control request');
  if (operation === 'rotate-default-passwords') {
    requireValue(payload.context?.type === 'repo' && Object.keys(payload.context).length === 1, 'Rotation must use repository action');
    const inputs = payload.inputs;
    requireValue(inputs && typeof inputs === 'object' && Object.keys(inputs).sort().join(',') === 'expectedReleaseSha,targets'
      && typeof inputs.expectedReleaseSha === 'string' && /^[0-9a-f]{40}$/.test(inputs.expectedReleaseSha), 'Invalid rotation preconditions');
    validateRotationTargets(inputs.targets);
    return { requestId, operation, expectedReleaseSha: inputs.expectedReleaseSha, targets: inputs.targets };
  }
  if (operation === 'publish-batch') {
    const context = payload.context;
    const batchPath = context?.path;
    const id = typeof batchPath === 'string' ? batchPath.slice('publication-batches/'.length, -'.json'.length) : '';
    requireValue(context?.type === 'entry' && context.name === 'publication-batches'
      && UUID.test(id) && batchPath === 'publication-batches/' + id + '.json', 'Batch must target a saved publication batch');
    requireValue(payload.inputs == null || (typeof payload.inputs === 'object' && !Array.isArray(payload.inputs) && Object.keys(payload.inputs).length === 0),
      'Batch action does not accept inputs');
    return { requestId, operation, batchPath };
  }
  if (operation === 'rebuild') { requireValue(payload.context?.type === 'repo', 'Rebuild must use repository action'); return { requestId, operation }; }
  const entryPath = payload.context?.path;
  const id = typeof entryPath === 'string' ? entryPath.slice('manage/'.length, -'.json'.length) : '';
  requireValue(UUID.test(id) && payload.context.type === 'entry' && payload.context.name === 'manage' && entryPath === 'manage/' + id + '.json',
    'Action must target a management record');
  const submitted = payload.context?.data?.content;
  const record = operation === 'apply-password' && !submitted
    ? readManagementRecord?.(entryPath)
    : submitted;
  requireValue(record?.articleId === id, 'Action must target a management record');
  requireValue(Number.isSafeInteger(record.sequence) && record.sequence >= 0 && /^[0-9a-f]{64}$/.test(record.sourceRevision), 'Missing source precondition');
  if (operation === 'apply-password') {
    requireValue(payload.inputs == null || (typeof payload.inputs === 'object' && !Array.isArray(payload.inputs) && Object.keys(payload.inputs).length === 0),
      'Apply password does not accept inputs; configure GitHub Actions Secrets');
  }
  const restoreSnapshot = payload.inputs?.snapshot;
  if (operation === 'restore') requireValue(typeof restoreSnapshot === 'string' && /^[0-9a-f]{64}$/.test(restoreSnapshot), 'Invalid restore snapshot');
  return { requestId, operation, articleId: id, expectedSequence: record.sequence, expectedSource: record.sourceRevision, ...(operation === 'restore' ? { restoreSnapshot } : {}) };
}
