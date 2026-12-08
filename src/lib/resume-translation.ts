import type { PreparedResume, ResumeDocument } from './resume-dsl.ts';
import { readPreparedResume } from './resume-source.ts';

export function readEnglishResume(resume: PreparedResume | null): ResumeDocument | null {
  if (!resume) return null;
  const english = readPreparedResume(process.env, 'resume-en.json');
  if (!english) return null;
  if (english.revision !== resume.revision) throw new Error('English resume revision mismatch');
  return english.document;
}
