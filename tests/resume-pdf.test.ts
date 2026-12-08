import test from 'node:test';
import assert from 'node:assert/strict';
import { layoutResumePdf } from '../src/lib/resume-pdf.ts';
import type { ResumeDocument } from '../src/lib/resume-dsl.ts';

const metrics = { widthOfTextAtSize: (text: string, size: number) => Array.from(text).length * size };
const fonts = { regular: metrics, bold: metrics };
const document: ResumeDocument = {
  name: '合成测试', role: '软件开发', email: 'fixture@example.invalid',
  intro: [{ type: 'text', text: '构建可靠的软件。' }],
  sections: [{ title: '工作经历', blocks: [
    { type: 'company', title: '测试企业', date: '2022.01 – 2026.01' },
    { type: 'project', title: '示例项目' },
    { type: 'list', items: [[{ type: 'strong', text: '稳定交付' }, { type: 'text', text: '与团队协作。' }, { type: 'link', text: '示例链接', href: 'https://example.invalid/' }]] },
  ] }],
};

test('current compact content fits one A4 page with model order, emphasis and link targets', () => {
  const pages = layoutResumePdf(document, '+86 100 0000 0000', fonts);
  assert.equal(pages.length, 1);
  const text = pages[0].runs.map((run) => run.text).join('');
  assert.ok(text.includes('fixture@example.invalid  |  +86 100 0000 0000'));
  assert.ok(text.indexOf('测试企业') < text.indexOf('示例项目'));
  assert.ok(pages[0].runs.some((run) => run.text === '稳定交付' && run.face === 'bold'));
  assert.ok(pages[0].runs.some((run) => run.href === 'https://example.invalid/'));
});

test('experience dates use the right margin on the title row and when space is tight', () => {
  const date = '2022.01 – 2026.01';
  const short = '测试企业';
  const long = '较长的经历标题'.repeat(6);
  const [page] = layoutResumePdf({ ...document, sections: [{ title: '工作经历', blocks: [
    { type: 'company', title: short, date },
    { type: 'company', title: long, date },
  ] }] }, '', fonts);
  const dates = page.runs.filter(run => run.text === date);
  assert.equal(dates.length, 2);
  for (const run of dates) {
    assert.ok(Math.abs(run.x + metrics.widthOfTextAtSize(date, run.size) - (595.28 - 36)) < 0.01);
  }
  const shortTitle = page.runs.find(run => run.text === short)!;
  const longTitle = page.runs.find(run => run.text === long)!;
  assert.equal(dates[0].top, shortTitle.top);
  assert.ok(dates[0].x > shortTitle.x + metrics.widthOfTextAtSize(short, shortTitle.size));
  assert.ok(dates[1].top > longTitle.top);
});

test('long CJK paragraphs wrap and paginate without dropping or overflowing text', () => {
  const long = '多行中文内容用于分页验证。'.repeat(600);
  const extended: ResumeDocument = { ...document, sections: [{ title: '扩展内容', blocks: [{ type: 'paragraph', content: [{ type: 'text', text: long }] }] }] };
  const pages = layoutResumePdf(extended, '', fonts);
  assert.ok(pages.length > 1);
  assert.equal(pages.flatMap((page) => page.runs).filter((run) => run.text.includes('多')).map((run) => run.text).join(''), long);
  for (const page of pages) for (const run of page.runs) {
    assert.ok(run.top >= 36 && run.top + run.size <= 841.89 - 36);
    assert.ok(run.x + metrics.widthOfTextAtSize(run.text, run.size) <= 595.28 - 36 + 0.01);
  }
});

test('short Latin words move intact to the next line and long words still wrap', () => {
  const intro = `${'中'.repeat(54)} Comlink ${'a'.repeat(180)}`;
  const pages = layoutResumePdf({ ...document, intro: [{ type: 'text', text: intro }] }, '', fonts);
  assert.ok(pages.flatMap(page => page.runs).some(run => run.text.startsWith('Comlink')));
  const runs = pages.flatMap(page => page.runs);
  assert.equal(runs.map(run => run.text).join('').replace(/\s/g, '').includes(intro.replace(/\s/g, '')), true);
  for (const run of runs) assert.ok(run.x + metrics.widthOfTextAtSize(run.text, run.size) <= 595.28 - 36 + 0.01);
});

test('explicit Markdown line break moves the linked label to a new PDF line', () => {
  const href = 'https://example.invalid/resume/';
  const intro: ResumeDocument['intro'] = [
    { type: 'text', text: '流式界面开发。' },
    { type: 'break' },
    { type: 'link', text: '个人博客 · 在线简历', href },
  ];
  const [page] = layoutResumePdf({ ...document, intro }, '', fonts);
  const sentence = page.runs.find(run => run.text === '流式界面开发。');
  const link = page.runs.find(run => run.href === href);
  assert.ok(sentence && link);
  assert.equal(link.x, sentence.x);
  assert.ok(link.top > sentence.top);
});


test('one-page layout keeps every bullet, date, emphasis and link when a compact profile fits', () => {
  const bullets = Array.from({ length: 49 }, (_, index) => [{ type: 'text' as const, text: 'Project contribution ' + (index + 1) }]);
  const extended: ResumeDocument = {
    ...document,
    sections: [...document.sections, { title: 'Selected work', blocks: [{ type: 'list', items: bullets }] }],
  };
  assert.ok(layoutResumePdf(extended, '', fonts).length > 1);

  const pages = layoutResumePdf(extended, '', fonts, { fitOnePage: true });
  assert.equal(pages.length, 1);
  const { runs } = pages[0];
  assert.deepEqual(runs.filter(run => run.text.startsWith('· Project contribution ')).map(run => run.text), bullets.map(([bullet]) => '· ' + bullet.text));
  assert.ok(runs.some(run => run.text === '2022.01 – 2026.01' && run.face === 'bold'));
  assert.ok(runs.some(run => run.text === '稳定交付' && run.face === 'bold'));
  assert.ok(runs.some(run => run.href === 'https://example.invalid/'));
  for (const run of runs) {
    assert.ok(run.top >= 24 && run.top + run.size <= 841.89 - 24);
    assert.ok(run.x >= 24 && run.x + metrics.widthOfTextAtSize(run.text, run.size) <= 595.28 - 24 + 0.01);
  }
});

test('content that cannot fit on one page falls back to the standard paginated layout', () => {
  const extended: ResumeDocument = {
    ...document,
    sections: [{ title: 'Selected work', blocks: [{
      type: 'list',
      items: Array.from({ length: 100 }, (_, index) => [{ type: 'text', text: 'Project contribution ' + (index + 1) }]),
    }] }],
  };
  const pages = layoutResumePdf(extended, '', fonts, { fitOnePage: true });
  assert.ok(pages.length > 1);
  assert.deepEqual(pages, layoutResumePdf(extended, '', fonts));
});
