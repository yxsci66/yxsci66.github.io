import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { validateResumeDocument, type PreparedResume } from './resume-dsl.ts';

/** Missing snapshots mean the optional feature is unpublished, including fixtures. */
export function readPreparedResume(
  env: { HARLEN_CONTENT_ROOT?: string } = process.env,
  file: 'resume.json' | 'resume-en.json' = 'resume.json',
): PreparedResume | null {
  if (!env.HARLEN_CONTENT_ROOT) return null;
  const path = resolve(env.HARLEN_CONTENT_ROOT, file);
  if (!existsSync(path)) return null;
  const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid prepared resume');
  const prepared = value as Record<string, unknown>;
  if (Object.keys(prepared).sort().join(',') !== 'document,revision' || typeof prepared.revision !== 'string' || !/^[a-f0-9]{64}$/.test(prepared.revision)) throw new Error('Invalid resume revision');
  validateResumeDocument(prepared.document);
  return prepared as unknown as PreparedResume;
}
