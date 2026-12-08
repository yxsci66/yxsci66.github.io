import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, PDFName, PDFString, degrees, rgb } from 'pdf-lib';
import type { ResumeDocument, ResumeInline } from './resume-dsl.ts';
import { resumeTheme } from './resume-theme.ts';

export interface ResumePdfFonts { regular: Uint8Array; bold: Uint8Array }
interface FontMetrics { widthOfTextAtSize(text: string, size: number): number }
type Face = 'regular' | 'bold';
export interface ResumePdfRun { text: string; x: number; top: number; size: number; face: Face; italic: boolean; href?: string; color: 'ink' | 'accent' | 'muted' }
export interface ResumePdfPage { runs: ResumePdfRun[]; rules: number[] }
export interface ResumePdfOptions { fitOnePage?: boolean }

interface LayoutProfile {
  margin: number;
  bodySize: number;
  lineHeight: number;
  spacing: number;
}

const pageWidth = 595.28;
const pageHeight = 841.89;
const standardProfile: LayoutProfile = { margin: 36, bodySize: 9.3, lineHeight: 13, spacing: 1 };
const compactProfiles: LayoutProfile[] = [
  { margin: 29, bodySize: 9.3, lineHeight: 12, spacing: 0.92 },
  { margin: 25, bodySize: 8.8, lineHeight: 11.1, spacing: 0.82 },
  { margin: 24, bodySize: 8.3, lineHeight: 10.2, spacing: 0.72 },
];

function layoutWithProfile(
  document: ResumeDocument, phone: string, fonts: Record<Face, FontMetrics>, profile: LayoutProfile,
): ResumePdfPage[] {
  const { margin, bodySize, lineHeight, spacing } = profile;
  const headingLeading = (size: number, leading: number) => Math.max(size + 2, leading * spacing);
  const pages: ResumePdfPage[] = [{ runs: [], rules: [] }];
  let top = margin;
  const current = () => pages[pages.length - 1];
  const ensure = (height: number) => {
    if (top + height > pageHeight - margin) { pages.push({ runs: [], rules: [] }); top = margin; }
  };
  const gap = (height: number) => { top += height * spacing; };
  const text = (inlines: ResumeInline[], options: { size?: number; indent?: number; bold?: boolean; color?: ResumePdfRun['color']; leading?: number } = {}) => {
    const size = options.size ?? bodySize;
    const leading = options.leading ?? lineHeight;
    const start = margin + (options.indent ?? 0);
    let x = start;
    ensure(leading);
    for (const inline of inlines) {
      if (inline.type === 'break') {
        top += leading;
        ensure(leading);
        x = start;
        continue;
      }
      const face: Face = options.bold || inline.type === 'strong' ? 'bold' : 'regular';
      const italic = inline.type === 'em';
      const href = inline.type === 'link' ? inline.href : undefined;
      // Keep short Latin words intact; individual long URLs still wrap safely.
      const tokens = inline.text.match(/[A-Za-z0-9][A-Za-z0-9._@:/+\-]*|[\s\S]/gu) ?? [];
      for (const token of tokens) {
        const tokenWidth = fonts[face].widthOfTextAtSize(token, size);
        if (x > start && tokenWidth <= pageWidth - margin - start && x + tokenWidth > pageWidth - margin) {
          top += leading; ensure(leading); x = start;
        }
        for (const char of Array.from(token)) {
          const width = fonts[face].widthOfTextAtSize(char, size);
          if (x > start && x + width > pageWidth - margin) { top += leading; ensure(leading); x = start; }
          if (x === start && /\s/u.test(char)) continue;
          const last = current().runs.at(-1);
          const color = href ? 'accent' : options.color ?? 'ink';
          if (last && last.top === top && last.face === face && last.italic === italic && last.size === size && last.href === href && last.color === color) last.text += char;
          else current().runs.push({ text: char, x, top, size, face, italic, color, ...(href ? { href } : {}) });
          x += width;
        }
      }
    }
    top += leading;
  };
  const plain = (value: string): ResumeInline[] => [{ type: 'text', text: value }];

  text(plain(document.name), { size: 25, leading: headingLeading(25, 31), bold: true, color: 'accent' });
  text(plain(document.role), { size: 12, leading: headingLeading(12, 18), bold: true });
  text([{ type: 'link', text: document.email, href: `mailto:${document.email}` }, ...(phone ? [{ type: 'text' as const, text: `  |  ${phone}` }] : [])], { color: 'muted' });
  gap(8);
  text(document.intro);
  gap(4);
  for (const section of document.sections) {
    ensure(42 * spacing);
    gap(6);
    text(plain(section.title), { size: 12, leading: Math.max(16, 18 * spacing), bold: true, color: 'accent' });
    current().rules.push(top - 2);
    gap(3);
    for (const block of section.blocks) {
      if (block.type === 'paragraph') { text(block.content); gap(2); }
      else if (block.type === 'list') {
        for (const item of block.items) {
          text([{ type: 'text', text: '· ' }, ...item], { indent: 7 });
          gap(1);
        }
      } else if (block.type === 'company') {
        const size = 10.4;
        const leading = headingLeading(size, 16);
        const dateX = pageWidth - margin - fonts.bold.widthOfTextAtSize(block.date, size);
        ensure(2 * leading);
        text(plain(block.title), { size, leading, bold: true });
        const title = current().runs.at(-1)!;
        const titleEnd = title.x + fonts.bold.widthOfTextAtSize(title.text, size);
        const fitsOnTitleLine = titleEnd + bodySize <= dateX;
        if (!fitsOnTitleLine) ensure(leading);
        current().runs.push({
          text: block.date, x: dateX, top: fitsOnTitleLine ? title.top : top,
          size, face: 'bold', italic: false, color: 'ink',
        });
        if (!fitsOnTitleLine) top += leading;
      } else if (block.type === 'project') {
        ensure(30 * spacing);
        text(plain(block.title), { size: 10, leading: headingLeading(10, 15), bold: true });
      }
    }
  }
  return pages;
}

function chooseResumePdfLayout(
  document: ResumeDocument, phone: string, fonts: Record<Face, FontMetrics>, options: ResumePdfOptions,
): { pages: ResumePdfPage[]; margin: number } {
  const pages = layoutWithProfile(document, phone, fonts, standardProfile);
  if (options.fitOnePage && pages.length > 1) {
    for (const profile of compactProfiles) {
      const compactPages = layoutWithProfile(document, phone, fonts, profile);
      if (compactPages.length === 1) return { pages: compactPages, margin: profile.margin };
    }
  }
  return { pages, margin: standardProfile.margin };
}

/** Pure layout keeps all text in model order and creates a fresh A4 page before overflow. */
export function layoutResumePdf(
  document: ResumeDocument, phone: string, fonts: Record<Face, FontMetrics>, options: ResumePdfOptions = {},
): ResumePdfPage[] {
  return chooseResumePdfLayout(document, phone, fonts, options).pages;
}

function color(hex: string) {
  return rgb(parseInt(hex.slice(1, 3), 16) / 255, parseInt(hex.slice(3, 5), 16) / 255, parseInt(hex.slice(5, 7), 16) / 255);
}

/** Browser-local PDF with embedded CJK fonts and selectable text (no DOM screenshot). */
export async function renderResumePdf(
  document: ResumeDocument, phone: string, bytes: ResumePdfFonts, options: ResumePdfOptions = {},
): Promise<Uint8Array<ArrayBuffer>> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const fonts = {
    // Assets are subset during publication. Fontkit's runtime TTF subsetting can
    // silently drop CJK outlines, so preserve those audited font files verbatim.
    regular: await pdf.embedFont(bytes.regular, { subset: false, features: { liga: false, locl: false } }),
    bold: await pdf.embedFont(bytes.bold, { subset: false, features: { liga: false, locl: false } }),
  };
  pdf.setTitle(`${document.name} · ${document.role}`);
  pdf.setAuthor(document.name);
  pdf.setCreator("Harlan's World");
  const { pages, margin } = chooseResumePdfLayout(document, phone, fonts, options);
  for (const layout of pages) {
    const page = pdf.addPage([pageWidth, pageHeight]);
    page.drawRectangle({ x: 0, y: 0, width: pageWidth, height: pageHeight, color: color(resumeTheme.paper) });
    for (const rule of layout.rules) page.drawLine({ start: { x: margin, y: pageHeight - rule }, end: { x: pageWidth - margin, y: pageHeight - rule }, thickness: 0.5, color: color(resumeTheme.line) });
    for (const run of layout.runs) {
      const font = fonts[run.face];
      const baseline = pageHeight - run.top - run.size;
      page.drawText(run.text, { x: run.x, y: baseline, size: run.size, font, xSkew: degrees(run.italic ? 12 : 0), color: color(resumeTheme[run.color]) });
      if (run.href) {
        const annotation = pdf.context.obj({
          Type: 'Annot', Subtype: 'Link', Rect: [run.x, baseline - 1, run.x + font.widthOfTextAtSize(run.text, run.size), baseline + run.size],
          Border: [0, 0, 0], A: { Type: 'Action', S: 'URI', URI: PDFString.of(run.href) },
        });
        const annotations = page.node.get(PDFName.of('Annots'));
        if (!annotations) page.node.set(PDFName.of('Annots'), pdf.context.obj([pdf.context.register(annotation)]));
        else page.node.Annots()!.push(pdf.context.register(annotation));
      }
    }
  }
  return new Uint8Array(await pdf.save());
}
