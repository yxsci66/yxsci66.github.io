import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { requireValue } from './content.ts';
import { git, writeJson } from './repository.ts';
import { parseResumeSource, type ResumeSource } from '../../src/lib/resume-dsl.ts';
import { encryptResumeOwner } from '../../src/lib/resume-crypto.ts';

export const resumeSourcePath = 'resume/resume.md';
const objectId = /^[0-9a-f]{40}$/;
const require = createRequire(import.meta.url);
const subsetFont: (font: Buffer, text: string, options: { targetFormat: 'truetype' }) => Promise<Buffer> = require('subset-font');

export function resumeBlob(root: string, commit: string): string | null {
  requireValue(objectId.test(commit), 'Invalid private source commit');
  if (commit === '0'.repeat(40)) return null;
  const entry = git(root, ['ls-tree', commit, '--', resumeSourcePath]);
  if (!entry) return null;
  const match = /^100644 blob ([0-9a-f]{40})\tresume\/resume\.md$/.exec(entry);
  requireValue(match, 'Resume source must be a regular, tracked Markdown file');
  return match[1];
}

export function readResumeBlob(root: string, blob: string) {
  requireValue(objectId.test(blob), 'Invalid resume source revision');
  const size = Number(git(root, ['cat-file', '-s', blob]));
  requireValue(size > 0 && size <= 64 * 1024, 'Resume source outside size limit');
  try {
    return parseResumeSource(git(root, ['cat-file', 'blob', blob]));
  } catch {
    throw new Error('Invalid resume Markdown. Check the private resume DSL locally before publishing.');
  }
}

export async function prepareResume(root: string, prepared: string, blob: string | null | undefined, key: string | undefined): Promise<string[]> {
  if (!blob) return [];
  const source = readResumeBlob(root, blob);
  requireValue(source.publish && key, 'Published resume and its dedicated export key are required');
  return prepareResumeDocument(prepared, source, key);
}

export async function prepareResumeDocument(prepared: string, source: Extract<ResumeSource, { publish: true }>, key: string): Promise<string[]> {
  const revision = randomBytes(32).toString('hex');
  const owner = await encryptResumeOwner({ name: source.ownerName, phone: source.ownerPhone }, key, revision);
  await writeJson(path.join(prepared, 'resume.json'), { revision, document: source.document });
  const assets = path.join(prepared, 'public', 'resume-assets');
  await mkdir(assets, { recursive: true });
  // Include only glyphs from the public model, the owner name glyphs and a fixed alphabet for contact text.
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 @.+()-_|•·';
  const characters = [...new Set([...JSON.stringify(source.document), ...source.ownerName, ...alphabet])].sort().join('');
  const upstream = new URL('../../vendor/resume-fonts/', import.meta.url);
  for (const name of ['NotoSansSC-Regular.ttf', 'NotoSansSC-Bold.ttf']) {
    const font = await readFile(new URL(name, upstream));
    const subset = await subsetFont(font, characters, { targetFormat: 'truetype' });
    await writeFile(path.join(assets, name), subset);
  }
  await copyFile(new URL('OFL.txt', upstream), path.join(assets, 'OFL.txt'));
  await writeJson(path.join(assets, 'owner.json'), { version: 2, revision, owner });
  const digits = source.ownerPhone.replace(/\D/g, '');
  const local = digits.slice(-11);
  const forbidden = [key, source.ownerPhone, digits, local];
  if (source.ownerName !== source.document.name) forbidden.push(source.ownerName);
  if (/^1\d{10}$/.test(local)) {
    forbidden.push(
      [local.slice(0, 3), local.slice(3, 7), local.slice(7)].join('-'),
      [local.slice(0, 3), local.slice(3, 7), local.slice(7)].join(' '),
    );
  }
  return [...new Set(forbidden)];
}

export async function readResumePush(eventFile: string) {
  const event = JSON.parse(await readFile(eventFile, 'utf8')) as Record<string, unknown>;
  requireValue(typeof event.before === 'string' && objectId.test(event.before)
    && typeof event.after === 'string' && objectId.test(event.after) && event.ref === 'refs/heads/main', 'Invalid resume push event');
  return { before: event.before, after: event.after };
}
