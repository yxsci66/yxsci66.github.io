import { digest, requireValue, UUID } from './content.ts';
import type { Operation } from './transaction.ts';
export function parseControl(payload: any, readManagementRecord?: (path: string) => unknown): Operation {
  requireValue(payload?.source === 'pages-cms' && payload.repository?.owner === 'yxsci66' && payload.repository?.repo === 'harlan-blog-content' && payload.repository?.ref === 'main', 'Unexpected control repository');
  requireValue(payload.triggeredBy?.githubUsername?.toLowerCase() === 'yxsci66', 'Only the repository owner can publish');
  const timestamp = Date.parse(payload.triggeredAt);
  requireValue(Number.isFinite(timestamp) && timestamp <= Date.now() + 5 * 60 * 1000 && timestamp >= Date.now() - 24 * 60 * 60 * 1000, 'Expired control request');
  const operation = payload.action?.name;
  requireValue(['publish','withdraw','apply-password','rotate-password','restore','rebuild'].includes(operation), 'Unknown editorial action');
  const requestId = digest(JSON.stringify(payload));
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
