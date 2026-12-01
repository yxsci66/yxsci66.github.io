import { parseDocument } from 'yaml';
import { Lexer, type Token, type Tokens } from 'marked';

export type ResumeInline = { type: 'text' | 'strong' | 'em'; text: string } | { type: 'link'; text: string; href: string } | { type: 'break' };
export type ResumeBlock = { type: 'paragraph'; content: ResumeInline[] } | { type: 'list'; items: ResumeInline[][] }
  | { type: 'company'; title: string; date: string } | { type: 'project'; title: string };
export interface ResumeSection { title: string; blocks: ResumeBlock[] }
export interface ResumeDocument { name: string; role: string; email: string; intro: ResumeInline[]; sections: ResumeSection[] }
export interface PreparedResume { revision: string; document: ResumeDocument }
export type ResumeSource = { publish: false } | { publish: true; ownerPhone: string; ownerName: string; document: ResumeDocument };

const phone = /(?:\+?86[\s().\u2010-\u2015-]*)?1[3-9](?:[\s().\u2010-\u2015-]*\d){9}|(?:\d[ ()\u2010-\u2015-]*){11,}/;
const emailPattern = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$/;
const dateRange = /^\d{4}\.(?:0[1-9]|1[0-2])\s*[-–—]\s*(?:\d{4}\.(?:0[1-9]|1[0-2])|至今)$/;
function fail(message: string): never { throw new Error(`Invalid resume: ${message}`); }
function publicText(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !value.trim()) fail('unsafe or empty public text');
  const normalized = value.normalize('NFKC').replace(/[\u200b-\u200d\u2060\ufeff]/g, '')
    .replace(/&#(?:x([0-9a-f]+)|(\d+));?/gi, (_match, hex: string, decimal: string) => {
      const point = Number.parseInt(hex ?? decimal, hex ? 16 : 10);
      return point <= 0x10ffff ? String.fromCodePoint(point) : '';
    }).replace(/&colon;/gi, ':');
  if (/[<>\u0000-\u0008]/.test(normalized) || phone.test(normalized) || /tel\s*:/i.test(normalized)) fail('unsafe or empty public text');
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
function validateInline(value: unknown): void {
  if (!Array.isArray(value) || !value.length) fail('missing inline content');
  for (const raw of value) {
    const token = record(raw);
    if (token.type === 'break') { keys(token, 'type'); continue; }
    publicText(token.text);
    if (token.type === 'link') { keys(token, 'type,text,href'); publicText(token.href); safeHref(token.href); }
    else { keys(token, 'type,text'); if (!['text', 'strong', 'em'].includes(String(token.type))) fail('unsupported inline token'); }
  }
  // Formatting boundaries must never be usable to reconstruct a phone number.
  publicText(value.map((token: ResumeInline) => token.type === 'break' ? '' : token.text).join(''));
}
export function validateResumeDocument(value: unknown): asserts value is ResumeDocument {
  const doc = record(value); keys(doc, 'name,role,email,intro,sections');
  publicText(doc.name); publicText(doc.role); publicText(doc.email);
  if (!emailPattern.test(doc.email)) fail('invalid email');
  validateInline(doc.intro);
  if (!Array.isArray(doc.sections)) fail('missing sections');
  for (const raw of doc.sections) {
    const section = record(raw); keys(section, 'title,blocks'); publicText(section.title);
    if (!Array.isArray(section.blocks) || !section.blocks.length) fail('empty section');
    let company = false;
    for (const rawBlock of section.blocks) {
      const block = record(rawBlock);
      switch (block.type) {
        case 'paragraph': keys(block, 'type,content'); validateInline(block.content); break;
        case 'list': keys(block, 'type,items'); if (!Array.isArray(block.items) || !block.items.length) fail('empty list'); block.items.forEach(validateInline); break;
        case 'company': keys(block, 'type,title,date'); publicText(block.title); publicText(block.date); if (!dateRange.test(block.date)) fail('invalid company date'); company = true; break;
        case 'project': keys(block, 'type,title'); publicText(block.title); if (!company) fail('project requires company'); break;
        default: fail('unsupported block');
      }
    }
  }
}
function inline(tokens: Token[]): ResumeInline[] {
  return tokens.map((token) => {
    if (token.type === 'br') return { type: 'break' };
    if (token.type === 'text' || token.type === 'escape') return { type: 'text', text: token.text };
    if (token.type === 'strong' || token.type === 'em') {
      const children = token.tokens;
      if (!children || children.some((item: Token) => item.type !== 'text' && item.type !== 'escape')) fail('nested emphasis is unsupported');
      return { type: token.type, text: children.map((item: Token) => 'text' in item ? item.text : '').join('') };
    }
    if (token.type === 'link') {
      if (token.title || !token.tokens || token.tokens.some((item: Token) => item.type !== 'text')) fail('link labels must be plain text');
      safeHref(token.href); return { type: 'link', text: token.text, href: token.href };
    }
    return fail('unsupported inline Markdown');
  });
}

/** Remove explicit private Markdown ranges before any public parsing or validation. */
function visibleResumeBody(body: string): string {
  const lines: string[] = [];
  let depth = 0;
  let boundary = Infinity;
  for (const line of body.split('\n')) {
    const marker = line.trim();
    if (marker === '::: hidden') { depth++; continue; }
    if (marker === ':::') {
      if (!depth) fail('unmatched hidden block delimiter');
      depth--;
      continue;
    }
    if (marker.startsWith(':::')) fail('invalid hidden block delimiter');
    const headingLevel = /^ {0,3}(#{1,6})(?:[ \t]|$)/.exec(line)?.[1].length;
    if (depth) {
      if (headingLevel) boundary = Math.min(boundary, headingLevel);
      continue;
    }
    if (marker && Number.isFinite(boundary)) {
      if (!headingLevel || headingLevel > boundary) fail('hidden block must include all content under its heading');
      boundary = Infinity;
    }
    lines.push(line);
  }
  if (depth) fail('unclosed hidden block');
  return lines.join('\n');
}

/** Parse the private DSL; owner-only fields are never copied into the public document. */
export function parseResumeSource(raw: string): ResumeSource {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(raw.replace(/^\uFEFF/, ''));
  if (!match) fail('frontmatter required');
  const yaml = parseDocument(match[1], { schema: 'core', uniqueKeys: true, strict: true });
  if (yaml.errors.length || yaml.warnings.length || /(?:^|\s)[&*!]/m.test(match[1])) fail('unsafe frontmatter');
  const meta = record(yaml.toJS({ maxAliasCount: 0 }));
  const identityField = Object.hasOwn(meta, 'publicName') ? 'publicName' : Object.hasOwn(meta, 'ownerName') ? 'ownerName' : null;
  keys(meta, identityField ? `resumeVersion,publish,ownerPhone,${identityField}` : 'resumeVersion,publish,ownerPhone');
  if (meta.resumeVersion !== 1 || typeof meta.publish !== 'boolean' || typeof meta.ownerPhone !== 'string' || !/^\+?[\d ()-]{7,25}$/.test(meta.ownerPhone)) fail('invalid frontmatter');
  if (!meta.publish) return { publish: false };
  if (!identityField) fail('explicit public or owner name required');
  const mappedName = meta[identityField];
  const namePattern = /^[\p{L} ·-]{1,60}$/u;
  if (typeof mappedName !== 'string' || !namePattern.test(mappedName) || mappedName.trim() !== mappedName) fail('invalid name mapping');
  const sourceBody = match[2].replace(/\r\n?/g, '\n');
  const body = visibleResumeBody(sourceBody);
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
    if (token.type === 'heading' && token.depth === 3) {
      const company = /^(.*?)\s*·\s*(\d{4}\.\d{2}\s*[-–—]\s*(?:\d{4}\.\d{2}|至今))$/.exec(token.text);
      if (!company) fail('H3 requires company · date');
      section.blocks.push({ type: 'company', title: company[1].trim(), date: company[2] });
    } else if (token.type === 'heading' && token.depth === 4) section.blocks.push({ type: 'project', title: token.text });
    else if (token.type === 'paragraph') section.blocks.push({ type: 'paragraph', content: inline(token.tokens ?? fail('paragraph tokens required')) });
    else if (token.type === 'list' && !token.ordered) {
      section.blocks.push({ type: 'list', items: token.items.map((item: Tokens.ListItem) => {
        if (item.task || item.tokens.length !== 1 || item.tokens[0].type !== 'text') fail('nested lists are unsupported');
        return inline(item.tokens[0].tokens ?? Lexer.lexInline(item.tokens[0].text));
      }) });
    } else fail('unsupported block Markdown');
  }
  if (body !== sourceBody) document.sections = document.sections.filter((item) => item.blocks.length > 0);
  else if (!document.sections.length) fail('missing sections');
  validateResumeDocument(document);
  const normalizedOwnerName = ownerName.normalize('NFKC');
  const publicBody = body.slice(body.indexOf(heading.raw) + heading.raw.length);
  if (publicBody.normalize('NFKC').includes(normalizedOwnerName) || JSON.stringify(document).normalize('NFKC').includes(normalizedOwnerName)) fail('private name in public body');
  return { publish: true, ownerPhone: meta.ownerPhone, ownerName, document };
}
