import { prepareBatch, takeBatchPasswords } from './batch.ts';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createSnapshot, parseArticle, preparePublished, requireValue } from './content.ts';
import type { PublishedInput } from './content.ts';
import { git, listPrivateMediaHashes, loadEstablishedSlugs, loadSnapshot, persistCheckpoint, readLedger, refreshCheckout, scanSources, storeSnapshot, syncIndexes, writeJson } from './repository.ts';
import { reconcilePending, runTransaction } from './transaction.ts';
import type { Candidate, SavedSource } from './transaction.ts';
import { PublicPublisher, buildSite } from './github.ts';
import { publicationAuditPolicy, sealOutput } from './audit.ts';
import { parseControl, requireRotationActor } from './control.ts';
import { prepareResume, readResumeBlob, readResumePush, resumeBlob, resumeEnglishBlob } from './resume.ts';
import { isValidPassphrase } from '../../src/lib/passphrase.ts';

const codeRoot = fileURLToPath(new URL('../../', import.meta.url));
const privateRoot = path.resolve(process.env.HARLEN_PRIVATE_ROOT ?? process.argv[3] ?? '');
const command = process.argv[2];
const batchPasswords = takeBatchPasswords();
// Keep resolved repository secrets in this process only, away from subprocess environments.
const overridePassword = process.env.ARTICLE_PASSWORD_OVERRIDE || undefined;
const defaultPassword = process.env.ARTICLE_PASSWORD_DEFAULT || undefined;
const resumeKey = process.env.RESUME_EXPORT_KEY;
delete process.env.ARTICLE_PASSWORD_OVERRIDE;
delete process.env.ARTICLE_PASSWORD_DEFAULT;
delete process.env.RESUME_EXPORT_KEY;
requireValue(process.env.HARLEN_PRIVATE_ROOT || process.argv[3], 'HARLEN_PRIVATE_ROOT is required');
if (command === 'sync' || command === 'request' || command === 'resume-push') refreshCheckout(privateRoot);
const state = await readLedger(privateRoot);
async function inputsFor(candidate: Candidate): Promise<PublishedInput[]> {
  const result: PublishedInput[] = [];
  for (const [id, record] of Object.entries(candidate.articles)) if (record.snapshot) result.push({ snapshot: await loadSnapshot(privateRoot, id, record.snapshot), visibility: record.visibility, ...(record.visibility === 'password' ? { password: candidate.access[id] } : {}) });
  return result;
}
if (command === 'prepare') {
  requireValue(process.argv[4], 'New output directory required');
  const prepared = path.resolve(process.argv[4]);
  await preparePublished(await inputsFor(state), prepared);
  await prepareResume(privateRoot, prepared, state.resumeRevision, resumeKey, state.resumeEnglishRevision);
  console.log('Published snapshots prepared; no deployment performed.');
} else if (command === 'sync') {
  await persistCheckpoint(privateRoot, state);
  console.log('Saved drafts indexed; live snapshots unchanged.');
} else if (command === 'request' || command === 'resume-push') {
  requireValue(process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_REPOSITORY === 'yxsci66/harlan-blog-content' && process.env.GITHUB_REF === 'refs/heads/main', 'Publication runs only in the private main workflow');
  requireValue(process.env.PUBLISH_TOKEN, 'Scoped PUBLISH_TOKEN required');
  const publisher = new PublicPublisher('yxsci66/yxsci66.github.io', process.env.PUBLISH_TOKEN);
  const hooks = {
    persist: async () => persistCheckpoint(privateRoot, state),
    readAccessRecord: (articleId: string) => {
      const blob = git(privateRoot, ['rev-parse', '--verify', 'HEAD:access/' + articleId + '.json']);
      const record = JSON.parse(git(privateRoot, ['cat-file', 'blob', blob]));
      requireValue(record.articleId === articleId && record.online === true && record.visibility === 'password'
        && typeof record.frontendPassword === 'string', 'Invalid private access record');
      return { blob, password: record.frontendPassword };
    },
    createRelease: async (candidate: Candidate) => {
      const scratch = await mkdtemp(path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), 'harlen-prepared-'));
      const prepared = path.join(scratch, 'content');
      const inputs = await inputsFor(candidate);
      await preparePublished(inputs, prepared);
      const resumeForbidden = await prepareResume(privateRoot, prepared, candidate.resumeRevision, resumeKey, candidate.resumeEnglishRevision);
      buildSite(codeRoot, prepared);
      const policy = publicationAuditPolicy(inputs, candidate.access, await listPrivateMediaHashes(privateRoot));
      await sealOutput(path.join(codeRoot, 'dist'), [...policy.forbidden, ...resumeForbidden], policy.forbiddenHashes);
      return publisher.createRelease(path.join(codeRoot, 'dist'));
    },
    deploy: (sha: string) => publisher.deploy(sha),
  };
  const event = command === 'request' ? JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH!, 'utf8')) : undefined;
  const payload = JSON.parse(event?.inputs?.payload ?? 'null');
  if (payload?.action?.name === 'rotate-default-passwords') {
    requireRotationActor(process.env.GITHUB_ACTOR, process.env.GITHUB_TRIGGERING_ACTOR);
  }
  await reconcilePending(state, hooks);
  if (command === 'resume-push') {
    const { before, after } = await readResumePush(process.env.GITHUB_EVENT_PATH!);
    const revision = resumeBlob(privateRoot, after);
    const englishRevision = resumeEnglishBlob(privateRoot, after);
    const previousRevision = resumeBlob(privateRoot, before);
    const previousEnglishRevision = resumeEnglishBlob(privateRoot, before);
    const head = git(privateRoot, ['rev-parse', 'HEAD']);
    if (revision === previousRevision && englishRevision === previousEnglishRevision) {
      console.log('Push did not change the resume source.');
    } else if (revision !== resumeBlob(privateRoot, head) || englishRevision !== resumeEnglishBlob(privateRoot, head)) {
      console.log('A newer resume source superseded this push.');
    } else {
      requireValue(revision || (!previousRevision && !state.resumeRevision), 'Set publish: false to withdraw the resume before removing its source');
      const candidateRevision = revision && readResumeBlob(privateRoot, revision).publish ? revision : null;
      const candidateEnglishRevision = candidateRevision ? englishRevision : null;
      if (candidateRevision !== (state.resumeRevision ?? null) || candidateEnglishRevision !== (state.resumeEnglishRevision ?? null)) {
        const run = process.env.GITHUB_RUN_ID;
        const attempt = process.env.GITHUB_RUN_ATTEMPT;
        requireValue(run && /^\d+$/.test(run) && attempt && /^\d+$/.test(attempt), 'Invalid resume workflow run identity');
        await runTransaction(state, {
          requestId: `resume-${run}-${attempt}`,
          operation: 'resume',
          resumeRevision: candidateRevision,
          resumeEnglishRevision: candidateEnglishRevision,
        }, undefined, hooks);
        console.log('Exact resume deployment confirmed.');
      } else {
        console.log('Resume is already up to date.');
      }
    }
  } else {
    // A pending operation may have been deployed successfully even if this rerun's request has expired.
    const request = parseControl(payload, (entryPath) => {
      // Pages CMS may provide only the entry path. Pin the lookup to the GitHub dispatch revision.
      const dispatchRevision = process.env.GITHUB_SHA;
      requireValue(dispatchRevision && /^[0-9a-f]{40}$/.test(dispatchRevision), 'Missing dispatch revision');
      git(privateRoot, ['merge-base', '--is-ancestor', dispatchRevision, 'HEAD']);
      return JSON.parse(git(privateRoot, ['show', dispatchRevision + ':' + entryPath]));
    }, (requestId) => state.requests[requestId] === 'completed');
    git(privateRoot, ['diff','--exit-code','HEAD','--','posts','media']);
    const source = request.articleId ? (await scanSources(privateRoot)).find((item) => item.id === request.articleId) : undefined;
    let saved: SavedSource | undefined;
    if (source) {
      const metadata = parseArticle(source.raw, false).metadata;
      saved = { sourceRevision: source.sourceRevision, visibility: metadata.visibility as SavedSource['visibility'] };
      if (request.operation === 'publish') {
        const establishedSlugs = await loadEstablishedSlugs(privateRoot, state);
        const slug = establishedSlugs.get(source.id);
        const established = slug ? { article: { id: source.id, slug } } : undefined;
        establishedSlugs.delete(source.id);
        const snapshot = await createSnapshot(source.raw, privateRoot, established, new Set(establishedSlugs.values()));
        await storeSnapshot(privateRoot, snapshot);
        saved.snapshot = snapshot.hash;
      }
      if (request.operation === 'restore') await loadSnapshot(privateRoot, source.id, request.restoreSnapshot!);
    }
    if (request.operation === 'publish-batch') {
      const batch = await prepareBatch(privateRoot, state, process.env.GITHUB_SHA, request.batchPath, batchPasswords);
      await runTransaction(state, request, undefined, hooks, defaultPassword, 'default', batch);
    } else if (request.operation === 'rotate-default-passwords') {
      requireValue(isValidPassphrase(defaultPassword) && isValidPassphrase(resumeKey) && resumeKey !== defaultPassword,
        'Rotation requires distinct valid resume and article passphrases in private Actions Secrets');
      await runTransaction(state, request, undefined, hooks, defaultPassword, 'default');
    } else {
      await runTransaction(state, request, saved, hooks, overridePassword ?? defaultPassword, overridePassword ? 'override' : 'default');
    }
    console.log('Exact public deployment confirmed and private online state reconciled.');
  }
} else if (command === 'sync-local') {
  await syncIndexes(privateRoot, state, false);
  await mkdir(path.join(privateRoot, 'ledger'), { recursive: true });
  await writeJson(path.join(privateRoot, 'ledger', 'state.json'), state);
} else throw new Error('Unknown CMS command');
