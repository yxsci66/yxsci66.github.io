import { parseDocument } from 'yaml';
import { Lexer, type Token, type Tokens } from 'marked';

export type ResumeInline = { type: 'text' | 'strong' | 'em'; text: string } | { type: 'link'; text: string; href: string } | { type: 'break' };
export type ResumeBlock = { type: 'paragraph'; content: ResumeInline[] } | { type: 'list'; items: ResumeInline[][] }
  | { type: 'company'; title: string; date: string } | { type: 'project'; title: string };
export interface ResumeSection { title: string; blocks: ResumeBlock[] }
export interface ResumeDocument { name: string; role: string; email: string; intro: ResumeInline[]; sections: ResumeSection[] }
export interface PreparedResume { revision: string; document: ResumeDocument }
export interface ResumeTranslation { document: ResumeDocument; fullDocument?: ResumeDocument; exportName?: string }
export type ResumeSource = { publish: false }
  | { publish: true; ownerPhone: string; ownerName: string; document: ResumeDocument; fullDocument?: ResumeDocument };

const phone = /(?:\+?86[\s().\u2010-\u2015-]*)?1[3-9](?:[\s().\u2010-\u2015-]*\d){9}|(?:\d[ ()\u2010-\u2015-]*){11,}/;
const emailPattern = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$/;
const dateRange = /^\d{4}\.(?:0[1-9]|1[0-2])\s*[-–—]\s*(?:\d{4}\.(?:0[1-9]|1[0-2])|至今|Present)$/;
function fail(message: string): never { throw new Error(`Invalid resume: ${message}`); }
function publicText(value: unknown, allowSpacing = false): asserts value is string {
  // Markdown emits standalone whitespace between adjacent inline elements.
  if (allowSpacing && typeof value === 'string' && /^[ \t\r\n]+$/.test(value)) return;
  if (typeof value !== 'string' || !value.trim()) fail('unsafe or empty public text');
  const normalized = value.normalize('NFKC').replace(/[\u200b-\u200d\u2060\ufeff]/g, '')
    .replace(/&#(?:x([0-9a-f]+)|(\d+));?/gi, (_match, hex: string, decimal: string) => {
      const point = Number.parseInt(hex ?? decimal, hex ? 16 : 10);
      return point <= 0x10ffff ? String.fromCodePoint(point) : '';
    }).replace(/&colon;/gi, ':');
  if (/[<>\u0000-\u0008]/.test(normalized) || phone.test(normalized) || /tel\s*:/i.test(normalized)) fail('unsafe or empty public text');
}
function privateText(value: unknown, allowWhitespace = false): asserts value is string {
  if (typeof value !== 'string' || (!allowWhitespace && !value.trim()) || /[\u0000-\u0008]/.test(value)) fail('unsafe or empty owner text');
}
function keys(value: Record<string, unknown>, expected: string): void {
  if (Object.keys(value).sort().join(',') !== expected.split(',').sort().join(',')) fail('unexpected model fields');
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('expected object');
  return value as Record<string, unknown>;
}
function safeHref(href: string): void {
  publicText(href);
  let url: URL;
  try { url = new URL(href); } catch { fail('invalid link'); }
  if (url.protocol !== 'https:' || url.username || url.password || /[\s\\]/.test(href)) fail('links must use HTTPS');
  try { publicText(decodeURIComponent(href)); } catch { fail('unsafe link encoding'); }
}
function validateInline(value: unknown, allowPrivateText: boolean): void {
  if (!Array.isArray(value) || !value.length) fail('missing inline content');
  for (const raw of value) {
    const token = record(raw);
    if (token.type === 'break') { keys(token, 'type'); continue; }
    if (allowPrivateText) privateText(token.text, token.type === 'text');
    else publicText(token.text, token.type === 'text');
    if (token.type === 'link') { keys(token, 'type,text,href'); publicText(token.href); safeHref(token.href); }
    else { keys(token, 'type,text'); if (!['text', 'strong', 'em'].includes(String(token.type))) fail('unsupported inline token'); }
  }
  const text = value.map((token: ResumeInline) => token.type === 'break' ? '' : token.text).join('');
  // Check across formatting boundaries for public phone numbers.
  if (allowPrivateText) privateText(text);
  else publicText(text);
}
export function validateResumeDocument(value: unknown, { allowPrivateText = false } = {}): asserts value is ResumeDocument {
  const validateText: (value: unknown) => asserts value is string = allowPrivateText ? privateText : publicText;
  const doc = record(value); keys(doc, 'name,role,email,intro,sections');
  validateText(doc.name); validateText(doc.role); publicText(doc.email);
  if (!emailPattern.test(doc.email)) fail('invalid email');
  validateInline(doc.intro, allowPrivateText);
  if (!Array.isArray(doc.sections)) fail('missing sections');
  for (const raw of doc.sections) {
    const section = record(raw); keys(section, 'title,blocks'); validateText(section.title);
    if (!Array.isArray(section.blocks) || !section.blocks.length) fail('empty section');
    let company = false;
    for (const rawBlock of section.blocks) {
      const block = record(rawBlock);
      switch (block.type) {
        case 'paragraph': keys(block, 'type,content'); validateInline(block.content, allowPrivateText); break;
        case 'list': keys(block, 'type,items'); if (!Array.isArray(block.items) || !block.items.length) fail('empty list'); block.items.forEach(item => validateInline(item, allowPrivateText)); break;
        case 'company': keys(block, 'type,title,date'); validateText(block.title); publicText(block.date); if (!dateRange.test(block.date)) fail('invalid company date'); company = true; break;
        case 'project': keys(block, 'type,title'); validateText(block.title); if (!company) fail('project requires company'); break;
        default: fail('unsupported block');
      }
    }
  }
}
type MarkdownMode = 'public' | 'joined' | 'scoped';

function inline(tokens: Token[], mode: MarkdownMode = 'public'): ResumeInline[] {
  return tokens.map((token) => {
    if (token.type === 'br') return { type: 'break' };
    if (token.type === 'text' || token.type === 'escape') return { type: 'text', text: token.text };
    if (token.type === 'strong' || token.type === 'em') {
      const children = token.tokens;
      if (children && children.every((item: Token) => item.type === 'text' || item.type === 'escape')) {
        return { type: token.type, text: children.map((item: Token) => 'text' in item ? item.text : '').join('') };
      }
      if (mode !== 'scoped') fail('nested emphasis is unsupported');
    }
    if (token.type === 'link') {
      try {
        if (token.title || !token.tokens || token.tokens.some((item: Token) => item.type !== 'text') || (mode !== 'public' && !token.text.trim())) fail('link labels must be plain text');
        safeHref(token.href); return { type: 'link', text: token.text, href: token.href };
      } catch (error) {
        if (mode === 'public') throw error;
        return { type: 'text', text: token.raw };
      }
    }
    if (mode === 'scoped') return { type: 'text', text: token.raw };
    return fail('unsupported inline Markdown');
  });
}

interface ResumeBodyRun { body: string; hidden: boolean; visibleOffset: number }

/** Remove private ranges from public input and keep their positions for owner rendering. */
function resumeBody(body: string, includeHidden: boolean): { visible: string; runs: ResumeBodyRun[] } {
  const lines: string[] = [];
  const runs: ResumeBodyRun[] = [];
  let runLines: string[] = [];
  let runOffset = 0;
  let visibleOffset = 0;
  function finishRun(hidden: boolean) {
    if (runLines.length) runs.push({ body: runLines.join('\n'), hidden, visibleOffset: runOffset });
    runLines = [];
    runOffset = visibleOffset;
  }
  let depth = 0;
  let boundary = Infinity;
  for (const line of body.split('\n')) {
    const marker = line.trim();
    if (marker === '::: hidden' || marker === ':::hidden') {
      if (!depth && includeHidden) finishRun(false);
      depth++;
      continue;
    }
    if (marker === ':::') {
      if (!depth) fail('unmatched hidden block delimiter');
      depth--;
      if (!depth && includeHidden) finishRun(true);
      continue;
    }
    if (marker.startsWith(':::')) fail('invalid hidden block delimiter');
    const headingLevel = /^ {0,3}(#{1,6})(?:[ \t]|$)/.exec(line)?.[1].length;
    if (includeHidden) runLines.push(line);
    if (depth) {
      if (headingLevel) boundary = Math.min(boundary, headingLevel);
      continue;
    }
    if (marker && Number.isFinite(boundary)) {
      if (!headingLevel || headingLevel > boundary) fail('hidden block must include all content under its heading');
      boundary = Infinity;
    }
    lines.push(line);
    visibleOffset += line.length + 1;
  }
  if (depth) fail('unclosed hidden block');
  if (includeHidden) finishRun(false);
  return { visible: lines.join('\n'), runs };
}

function literalBlock(raw: string): Extract<ResumeBlock, { type: 'paragraph' }> {
  const content: ResumeInline[] = [];
  for (const line of raw.trimEnd().split('\n')) {
    if (content.length) content.push({ type: 'break' });
    if (line) content.push({ type: 'text', text: line });
  }
  return { type: 'paragraph', content };
}

function sectionBlock(token: Token, mode: MarkdownMode = 'public', hasCompany = true): ResumeBlock {
  const allowLiteral = mode === 'scoped';
  if (token.type === 'heading' && token.depth === 3) {
    const company = /^(.*?)\s*·\s*(\d{4}\.\d{2}\s*[-–—]\s*(?:\d{4}\.\d{2}|至今|Present))$/.exec(token.text);
    if (company && (!allowLiteral || (company[1].trim() && dateRange.test(company[2])))) {
      return { type: 'company', title: company[1].trim(), date: company[2] };
    }
    if (!allowLiteral) fail('H3 requires company · date');
  } else if (token.type === 'heading' && token.depth === 4) {
    if (hasCompany && (!allowLiteral || token.text.trim())) return { type: 'project', title: token.text };
  } else if (token.type === 'paragraph') {
    return { type: 'paragraph', content: inline(token.tokens ?? fail('paragraph tokens required'), mode) };
  } else if (token.type === 'list' && !token.ordered) {
    const items: ResumeInline[][] = [];
    for (const item of token.items as Tokens.ListItem[]) {
      const text = item.tokens[0];
      const supportedText = text?.type === 'text' || (allowLiteral && text?.type === 'paragraph');
      if (item.task || item.tokens.length !== 1 || !supportedText) {
        if (allowLiteral) return literalBlock(token.raw);
        fail('nested lists are unsupported');
      }
      items.push(inline(text.tokens ?? Lexer.lexInline(text.text), mode));
    }
    return { type: 'list', items };
  }
  if (allowLiteral) return literalBlock(token.raw);
  return fail('unsupported block Markdown');
}

function parseCompleteBody(
  document: ResumeDocument,
  runs: Pick<ResumeBodyRun, 'body' | 'hidden'>[],
  mode: 'joined' | 'scoped',
): ResumeDocument {
  const allowLiteral = mode === 'scoped';
  const complete: ResumeDocument = { ...document, intro: [], sections: [] };
  let section: ResumeSection | undefined;
  let hiddenHeading = '';
  let hasCompany = false;
  let listMarker: string | undefined;

  function appendIntro(content: ResumeInline[]) {
    if (complete.intro.length) complete.intro.push({ type: 'break' });
    complete.intro.push(...content);
  }

  function finishSection() {
    if (!section) return;
    if (section.blocks.length) complete.sections.push(section);
    else if (!allowLiteral) fail('empty section');
    else if (hiddenHeading) {
      const literal = literalBlock(hiddenHeading);
      const previous = complete.sections.at(-1);
      if (previous) previous.blocks.push(literal);
      else appendIntro(literal.content);
    }
  }

  for (const { body, hidden } of runs) {
    if (!body.trim()) continue;
    if (body.startsWith('\n')) listMarker = undefined;
    for (const token of Lexer.lex(body)) {
      const previousListMarker = listMarker;
      listMarker = undefined;
      if (token.type === 'space') continue;
      if (token.type === 'heading' && token.depth === 2 && token.text.trim()) {
        finishSection();
        section = { title: token.text, blocks: [] };
        hiddenHeading = hidden ? token.raw : '';
        hasCompany = false;
        continue;
      }
      if (!section) {
        if (token.type === 'paragraph') appendIntro(inline(token.tokens ?? [], mode));
        else if (allowLiteral) appendIntro(literalBlock(token.raw).content);
        else fail('unsupported intro Markdown');
        continue;
      }
      const block = sectionBlock(token, mode, hasCompany);
      if (block.type === 'company') hasCompany = true;
      if (block.type === 'list') {
        listMarker = /^ {0,3}([-+*])(?:[ \t]|$)/.exec(token.raw)?.[1];
        const previous = section.blocks.at(-1);
        if (listMarker && listMarker === previousListMarker && previous?.type === 'list') {
          previous.items.push(...block.items);
          continue;
        }
      }
      section.blocks.push(block);
    }
    if (body.endsWith('\n')) listMarker = undefined;
  }
  finishSection();
  validateResumeDocument(complete, { allowPrivateText: true });
  return complete;
}

function completeDocument(document: ResumeDocument, runs: ResumeBodyRun[], headerEnd: number): ResumeDocument {
  const bodyRuns = runs.map(run => ({
    body: run.hidden ? run.body : run.body.slice(Math.max(0, headerEnd - run.visibleOffset)),
    hidden: run.hidden,
  }));
  // A private Setext underline could otherwise turn visible prose into a heading.
  if (!bodyRuns.some(run => run.hidden && /^ {0,3}(?:=+|-+)[ \t]*$/m.test(run.body))) {
    try {
      const body = bodyRuns.map(run => run.body).join('\n');
      return parseCompleteBody(document, [{ body, hidden: false }], 'joined');
    } catch (error) {
      if (!(error instanceof Error) || !error.message.startsWith('Invalid resume:')) throw error;
    }
  }
  // Scope unsupported markup to its visibility run to preserve later visible blocks.
  return parseCompleteBody(document, bodyRuns, 'scoped');
}

function readResumeMarkdown(raw: string) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(raw.replace(/^\uFEFF/, ''));
  if (!match) fail('frontmatter required');
  const yaml = parseDocument(match[1], { schema: 'core', uniqueKeys: true, strict: true });
  if (yaml.errors.length || yaml.warnings.length || /(?:^|\s)[&*!]/m.test(match[1])) fail('unsafe frontmatter');
  return { meta: record(yaml.toJS({ maxAliasCount: 0 })), body: match[2].replace(/\r\n?/g, '\n') };
}

/** Parse the private DSL; owner-only fields are never copied into the public document. */
export function parseResumeSource(raw: string, { includeHidden = false } = {}): ResumeSource {
  const { meta, body: sourceBody } = readResumeMarkdown(raw);
  const identityField = Object.hasOwn(meta, 'publicName') ? 'publicName' : Object.hasOwn(meta, 'ownerName') ? 'ownerName' : null;
  keys(meta, identityField ? `resumeVersion,publish,ownerPhone,${identityField}` : 'resumeVersion,publish,ownerPhone');
  if (meta.resumeVersion !== 1 || typeof meta.publish !== 'boolean' || typeof meta.ownerPhone !== 'string' || !/^\+?[\d ()-]{7,25}$/.test(meta.ownerPhone)) fail('invalid frontmatter');
  if (!meta.publish) return { publish: false };
  if (!identityField) fail('explicit public or owner name required');
  const mappedName = meta[identityField];
  const namePattern = /^[\p{L} ·-]{1,60}$/u;
  if (typeof mappedName !== 'string' || !namePattern.test(mappedName) || mappedName.trim() !== mappedName) fail('invalid name mapping');
  const { visible: body, runs } = resumeBody(sourceBody, includeHidden);
  if (/[<>]/.test(body) || phone.test(body) || /tel\s*:/i.test(body)) fail('private or HTML content in public body');
  const tokens = Lexer.lex(body).filter((token) => token.type !== 'space');
  const heading = tokens.shift();
  if (heading?.type !== 'heading' || heading.depth !== 1 || !/^[^·]+ · [^·]+$/.test(heading.text)) fail('expected H1 name · role');
  const [headingName, role] = (heading.text as string).split(' · ').map((part: string) => part.trim());
  const name = identityField === 'publicName' ? mappedName : headingName;
  const ownerName = identityField === 'publicName' ? headingName : mappedName;
  if (!namePattern.test(ownerName) || ownerName.normalize('NFKC') === name.normalize('NFKC')) fail('private and public names must differ');
  const contact = tokens.shift();
  if (contact?.type !== 'paragraph' || !contact.tokens || contact.tokens.length !== 1 || contact.tokens[0].type !== 'link') fail('one email contact required');
  const link = contact.tokens[0];
  const email = link.href.replace(/^mailto:/, '');
  if (link.href !== `mailto:${email}` || link.text !== email || link.title || !emailPattern.test(email)) fail('invalid mailto contact');
  const intro = tokens.shift();
  if (intro?.type !== 'paragraph' || !intro.tokens) fail('intro paragraph required');
  const document: ResumeDocument = { name, role, email, intro: inline(intro.tokens), sections: [] };
  let section: ResumeSection | undefined;
  for (const token of tokens) {
    if (token.type === 'heading' && token.depth === 2) {
      section = { title: token.text, blocks: [] }; document.sections.push(section); continue;
    }
    if (!section) fail('content requires H2 section');
    section.blocks.push(sectionBlock(token));
  }
  if (body !== sourceBody) document.sections = document.sections.filter((item) => item.blocks.length > 0);
  else if (!document.sections.length) fail('missing sections');
  validateResumeDocument(document);
  const normalizedOwnerName = ownerName.normalize('NFKC');
  const headingEnd = body.indexOf(heading.raw) + heading.raw.length;
  const publicBody = body.slice(headingEnd);
  if (publicBody.normalize('NFKC').includes(normalizedOwnerName) || JSON.stringify(document).normalize('NFKC').includes(normalizedOwnerName)) fail('private name in public body');
  const result: ResumeSource = { publish: true, ownerPhone: meta.ownerPhone, ownerName, document };
  if (runs.some(run => run.hidden && run.body.trim())) {
    const headerEnd = body.indexOf(contact.raw, headingEnd) + contact.raw.length;
    const complete = completeDocument(document, runs, headerEnd);
    if (JSON.stringify(complete) !== JSON.stringify(document)) result.fullDocument = complete;
  }
  return result;
}

export function isEnglishResumeExportName(value: unknown): value is string {
  return typeof value === 'string' && value.trim() === value && /^[A-Za-z][A-Za-z .()'-]{0,79}$/.test(value);
}

/** English Markdown inherits owner details and must use the same public alias and email. */
export function parseEnglishResumeSource(raw: string, chinese: Extract<ResumeSource, { publish: true }>): ResumeTranslation | null {
  const { meta, body } = readResumeMarkdown(raw);
  keys(meta, Object.hasOwn(meta, 'exportName') ? 'resumeVersion,publish,exportName' : 'resumeVersion,publish');
  const { exportName } = meta;
  if (exportName !== undefined && !isEnglishResumeExportName(exportName)) fail('invalid English export name');
  if (meta.resumeVersion !== 1 || typeof meta.publish !== 'boolean') fail('invalid English frontmatter');
  if (!meta.publish) return null;

  const header = [
    '---', 'resumeVersion: 1', 'publish: true',
    'ownerPhone: ' + JSON.stringify(chinese.ownerPhone),
    'ownerName: ' + JSON.stringify(chinese.ownerName),
    '---', '',
  ].join('\n');
  const translated = parseResumeSource(header + body, { includeHidden: true });
  if (!translated.publish || translated.document.name !== chinese.document.name || translated.document.email !== chinese.document.email) {
    fail('English resume must use the Chinese public name and email');
  }
  return { document: translated.document, fullDocument: translated.fullDocument, exportName };
}
