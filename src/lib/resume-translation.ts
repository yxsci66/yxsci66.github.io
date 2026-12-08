import { createHash } from 'node:crypto';
import translation from '../data/resume-en.json' with { type: 'json' };
import { validateResumeDocument, type PreparedResume, type ResumeDocument } from './resume-dsl.ts';

export function readEnglishResume(resume: PreparedResume | null): ResumeDocument | null {
  if (!resume) return null;
  // The export revision changes on each build. Compare the public document itself.
  const hash = createHash('sha256').update(JSON.stringify(resume.document)).digest('hex');
  if (hash !== translation.sourceSha256) return null;
  const document: unknown = translation.document;
  validateResumeDocument(document);
  return document;
}
