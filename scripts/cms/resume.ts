import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { requireValue } from './content.ts';
import { git, writeJson } from './repository.ts';
import { isValidPassphrase } from '../../src/lib/passphrase.ts';
import { parseEnglishResumeSource, parseResumeSource, type ResumeDocument, type ResumeSource, type ResumeTranslation } from '../../src/lib/resume-dsl.ts';
import { encryptResumeOwner, type ResumeOwner } from '../../src/lib/resume-crypto.ts';
import { resumeWorkHeadings } from '../../src/lib/resume-theme.ts';

export const resumeSourcePath = 'resume/resume.md';
const resumeEnglishSourcePath = 'resume/resume-en.md';
const objectId = /^[0-9a-f]{40}$/;
const require = createRequire(import.meta.url);
const subsetFont: (font: Buffer, text: string, options: { targetFormat: 'truetype' }) => Promise<Buffer> = require('subset-font');

function findResumeBlob(root: string, commit: string, sourcePath: string): string | null {
  requireValue(objectId.test(commit), 'Invalid private source commit');
  if (commit === '0'.repeat(40)) return null;
  const entry = git(root, ['ls-tree', commit, '--', sourcePath]);
  if (!entry) return null;
  const [metadata, filename] = entry.split('\t');
  const match = /^100644 blob ([0-9a-f]{40})$/.exec(metadata);
  requireValue(match && filename === sourcePath, 'Resume source must be a regular, tracked Markdown file');
  return match[1];
}

export function resumeBlob(root: string, commit: string): string | null {
  return findResumeBlob(root, commit, resumeSourcePath);
}

export function resumeEnglishBlob(root: string, commit: string): string | null {
  return findResumeBlob(root, commit, resumeEnglishSourcePath);
}

function readResumeMarkdown(root: string, blob: string): string {
  requireValue(objectId.test(blob), 'Invalid resume source revision');
  const size = Number(git(root, ['cat-file', '-s', blob]));
  requireValue(size > 0 && size <= 64 * 1024, 'Resume source outside size limit');
  return git(root, ['cat-file', 'blob', blob]);
}

export function readResumeBlob(root: string, blob: string, options: { includeHidden?: boolean } = {}) {
  try {
    return parseResumeSource(readResumeMarkdown(root, blob), options);
  } catch {
    throw new Error('Invalid resume Markdown. Check the private resume DSL locally before publishing.');
  }
}

export async function prepareResume(
  root: string,
  prepared: string,
  blob: string | null | undefined,
  passphrase: string | undefined,
  englishBlob?: string | null,
): Promise<string[]> {
  if (!blob) return [];
  const source = readResumeBlob(root, blob, { includeHidden: true });
  requireValue(source.publish && passphrase !== undefined, 'Published resume and its dedicated export passphrase are required');
  let english: ResumeTranslation | null = null;
  if (englishBlob) {
    try {
      english = parseEnglishResumeSource(readResumeMarkdown(root, englishBlob), source);
    } catch {
      throw new Error('Invalid English resume Markdown. Check the private English source before publishing.');
    }
  }
  return prepareResumeDocument(prepared, source, passphrase, english ?? undefined);
}

function resumeCharacters(document: ResumeDocument, ownerName: string, english?: ResumeDocument | null): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 @.+()'-_|•·";
  const generatedHeadings = Object.values(resumeWorkHeadings).join('');
  const content = JSON.stringify(document) + (english ? JSON.stringify(english) : '');
  return [...new Set([...content, ...ownerName, ...alphabet, ...generatedHeadings])].sort().join('');
}

export async function prepareResumeDocument(
  prepared: string,
  source: Extract<ResumeSource, { publish: true }>,
  passphrase: string,
  english?: ResumeTranslation,
): Promise<string[]> {
  requireValue(isValidPassphrase(passphrase), 'Invalid resume export passphrase');
  const revision = randomBytes(32).toString('hex');
  const details: ResumeOwner = { name: source.ownerName, phone: source.ownerPhone, englishName: english?.exportName };
  const publicCharacters = resumeCharacters(source.document, source.ownerName, english?.document);
  if (source.fullDocument || english?.fullDocument) {
    details.full = { document: source.fullDocument ?? source.document, fonts: { regular: '', bold: '' } };
    if (english?.fullDocument) details.full.englishDocument = english.fullDocument;
  }
  const privateCharacters = details.full && resumeCharacters(details.full.document, source.ownerName, details.full.englishDocument);
  const publicFonts = new Map<string, Buffer>();
  const upstream = new URL('../../vendor/resume-fonts/', import.meta.url);
  for (const [face, name] of [['regular', 'NotoSansSC-Regular.ttf'], ['bold', 'NotoSansSC-Bold.ttf']] as const) {
    const font = await readFile(new URL(name, upstream));
    publicFonts.set(name, await subsetFont(font, publicCharacters, { targetFormat: 'truetype' }));
    if (details.full && privateCharacters) {
      const privateFont = await subsetFont(font, privateCharacters, { targetFormat: 'truetype' });
      details.full.fonts[face] = privateFont.toString('base64url');
    }
  }
  const owner = await encryptResumeOwner(details, passphrase, revision);
  await writeJson(path.join(prepared, 'resume.json'), { revision, document: source.document });
  if (english) await writeJson(path.join(prepared, 'resume-en.json'), { revision, document: english.document });
  const assets = path.join(prepared, 'public', 'resume-assets');
  await mkdir(assets, { recursive: true });
  for (const [name, font] of publicFonts) await writeFile(path.join(assets, name), font);
  await copyFile(new URL('OFL.txt', upstream), path.join(assets, 'OFL.txt'));
  await writeJson(path.join(assets, 'owner.json'), { version: owner.version, revision, owner });
  const digits = source.ownerPhone.replace(/\D/g, '');
  const local = digits.slice(-11);
  const forbidden = [passphrase, source.ownerPhone, digits, local];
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
