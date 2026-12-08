import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnglishResumeSource, parseResumeSource, validateResumeDocument } from '../src/lib/resume-dsl.ts';
import { readPreparedResume } from '../src/lib/resume-source.ts';

const source = `---
resumeVersion: 1
publish: true
ownerPhone: "19900000001"
ownerName: 示例私名
---
# 示例候选人 · 软件工程师

[candidate@example.invalid](mailto:candidate@example.invalid)

开发可靠的 **软件**，记录 *实践*。

## 工作经历

### 示例公司 · 2024.01 - 至今

#### 示例项目

- **实现。** 交付 [示例工具](https://example.invalid/tool)。
- 保留原始工作描述。

## 教育经历

示例大学 · 本科 · 2018.09 - 2022.06
`;

test('DSL normalizes ordered sections and formatting without copying private phone', () => {
  const parsed = parseResumeSource(source);
  assert.equal(parsed.publish, true);
  if (!parsed.publish) return;
  assert.equal(parsed.ownerPhone, '19900000001');
  assert.equal(parsed.ownerName, '示例私名');
  assert.ok(!JSON.stringify(parsed.document).includes(parsed.ownerName));
  assert.equal(parsed.document.sections[0].blocks[0].type, 'company');
  assert.equal(parsed.document.sections[0].blocks[2].type, 'list');
  assert.equal(parsed.document.intro[1].type, 'strong');
  assert.ok(!JSON.stringify(parsed.document).includes(parsed.ownerPhone));
});

test('resume links can be separated by a soft line break or a space', () => {
  for (const separator of ['\n', ' ']) {
    const intro = '[Portfolio](https://example.invalid/work)' + separator + '[Blog](https://example.invalid/blog)';
    const parsed = parseResumeSource(source.replace('开发可靠的 **软件**，记录 *实践*。', intro));
    assert.ok(parsed.publish);
    assert.deepEqual(parsed.document.intro, [
      { type: 'link', text: 'Portfolio', href: 'https://example.invalid/work' },
      { type: 'text', text: separator },
      { type: 'link', text: 'Blog', href: 'https://example.invalid/blog' },
    ]);
  }
});

test('inline spacing cannot hide a phone number or stand in for content', () => {
  const parsed = parseResumeSource(source);
  assert.ok(parsed.publish);
  for (const intro of [
    [{ type: 'text', text: '\n' }],
    [{ type: 'link', text: ' ', href: 'https://example.invalid' }, { type: 'text', text: 'Blog' }],
    [{ type: 'strong', text: '199' }, { type: 'text', text: '\n' }, { type: 'em', text: '00000001' }],
  ]) {
    assert.throws(() => validateResumeDocument({ ...parsed.document, intro }), /unsafe or empty public text/);
  }
});

test('unpublished source needs only valid inactive frontmatter', () => {
  assert.deepEqual(parseResumeSource(source.replace('publish: true', 'publish: false').split('# 示例')[0]), { publish: false });
});

test('DSL rejects unsupported structure, phone, raw HTML and unsafe links', () => {
  for (const change of [
    source.replace('# 示例候选人 · 软件工程师', '# missing role'),
    source.replace('2024.01 - 至今', 'yesterday'),
    source.replace('### 示例公司 · 2024.01 - 至今', ''),
    source.replace('开发可靠的', '<img src=x>开发可靠的'),
    source.replace('开发可靠的', '199-0000-0001 开发可靠的'),
    source.replace('开发可靠的', '**199**00000001 开发可靠的'),
    source.replace('开发可靠的', '１９９０００００００１ 开发可靠的'),
    source.replace('开发可靠的', '199\u200b00000001 开发可靠的'),
    source.replace('开发可靠的', '&#49;9900000001 开发可靠的'),
    source.replace('开发可靠的', '[电话](tel:19900000001) 开发可靠的'),
    source.replace('https://example.invalid/tool', 'javascript:alert'),
    source.replace('https://example.invalid/tool', 'https://example.invalid/%3Cscript%3E'),
    source.replace('## 教育经历', '> 引用不在 DSL 范围\n\n## 教育经历'),
    source.replace('resumeVersion: 1', 'resumeVersion: 2'),
    source.replace('publish: true', 'publish: "true"'),
    source.replace('ownerPhone: "19900000001"', 'ownerPhone: "19900000001"\nunknown: true'),
    source.replace('publish: true', 'publish: true\npublish: false'),
    source.replace('resumeVersion: 1', 'resumeVersion: &version 1'),
  ]) assert.throws(() => parseResumeSource(change), /resume/);
});

test('prepared input validation rejects unknown fields and private material', () => {
  const parsed = parseResumeSource(source);
  if (!parsed.publish) throw new Error('fixture must publish');
  assert.throws(() => validateResumeDocument({ ...parsed.document, ownerPhone: parsed.ownerPhone }));
  assert.throws(() => validateResumeDocument({ ...parsed.document, name: parsed.ownerPhone }));
  const directory = mkdtempSync(join(tmpdir(), 'resume-dsl-'));
  try {
    assert.equal(readPreparedResume({}), null);
    assert.equal(readPreparedResume({ HARLEN_CONTENT_ROOT: directory }), null);
    const snapshot = { revision: 'a'.repeat(64), document: parsed.document };
    writeFileSync(join(directory, 'resume.json'), JSON.stringify(snapshot), 'utf8');
    assert.deepEqual(readPreparedResume({ HARLEN_CONTENT_ROOT: directory }), snapshot);
    writeFileSync(join(directory, 'resume.json'), JSON.stringify({ ...snapshot, ownerPhone: parsed.ownerPhone }), 'utf8');
    assert.throws(() => readPreparedResume({ HARLEN_CONTENT_ROOT: directory }));
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('private H1 name maps to the public alias without leaking private fields', () => {
  const mapped = source.replace('ownerName: 示例私名', 'publicName: Harlan').replace('# 示例候选人', '# 示例私名');
  const result = parseResumeSource(mapped);
  assert.ok(result.publish);
  assert.equal(result.ownerName, '示例私名');
  assert.equal(result.document.name, 'Harlan');
  assert.deepEqual(parseResumeSource(mapped.replace(/\n/g, '\r\n')), result);
  assert.ok(!JSON.stringify(result.document).includes(result.ownerName));
  assert.throws(() => parseResumeSource(mapped.replace('publicName: Harlan\n', '')), /explicit public or owner name required/);
  assert.throws(() => parseResumeSource(mapped.replace('publicName: Harlan', 'publicName: 示例私名')), /private and public names must differ/);
  assert.throws(() => parseResumeSource(mapped.replace('开发可靠的', '示例私名开发可靠的')), /private name in public body/);
});

test('hidden entries and heading subtrees are removed before public validation', () => {
  const withHiddenItem = source.replace('- 保留原始工作描述。', [
    '::: hidden', '- 示例私名与 19900000001 <private>', ':::', '- 保留原始工作描述。',
  ].join('\n'));
  const withHiddenHeadings = withHiddenItem.replace('## 教育经历', [
    '::: hidden', '#### 私有项目', '- 内部项目工作', ':::', '',
    '::: hidden', '### 私有公司 · 2020.01 - 2022.01', '#### 下属项目', '- 内部公司工作', ':::', '',
    '::: hidden', '## 私有板块', '保留在私有源稿', ':::', '', '## 教育经历',
  ].join('\n'));
  assert.deepEqual(parseResumeSource(withHiddenHeadings), parseResumeSource(source));
  assert.deepEqual(parseResumeSource(withHiddenHeadings.replace(/\n/g, '\r\n')), parseResumeSource(source));
});

test('invalid hiding directives and incomplete heading blocks fail closed', () => {
  for (const prefix of [':::\n', '::: hidden\n', '::: hidden typo\n']) {
    assert.throws(() => parseResumeSource(source.replace('## 教育经历', prefix + '## 教育经历')), /hidden block/);
  }
  assert.throws(() => parseResumeSource(source.replace('#### 示例项目', '::: hidden\n#### 示例项目\n:::')), /include all content/);
});

test('hiding the only entry drops the empty parent section', () => {
  const input = source.replace('示例大学 · 本科 · 2018.09 - 2022.06',
    '::: hidden\n示例大学 · 本科 · 2018.09 - 2022.06\n:::');
  const result = parseResumeSource(input);
  assert.ok(result.publish);
  assert.deepEqual(result.document.sections.map(section => section.title), ['工作经历']);
});

test('opt-in parsing restores hidden list content and keeps the public document filtered', () => {
  const input = source.replace('- 保留原始工作描述。', [
    '::: hidden',
    '- **内部事项**：示例私名、19900000001 <private>。[例子](https://example.invalid/private)',
    ':::',
    '- 保留原始工作描述。',
  ].join('\n'));
  const result = parseResumeSource(input, { includeHidden: true });
  assert.ok(result.publish && result.fullDocument);
  const original = parseResumeSource(source);
  assert.ok(original.publish);
  assert.deepEqual(result.document, original.document);
  assert.equal(result.fullDocument.name, result.document.name);
  assert.equal(result.fullDocument.role, result.document.role);
  assert.equal(result.fullDocument.email, result.document.email);
  assert.deepEqual(result.fullDocument.sections[0].blocks[2], {
    type: 'list',
    items: [
      [{ type: 'strong', text: '实现。' }, { type: 'text', text: ' 交付 ' },
        { type: 'link', text: '示例工具', href: 'https://example.invalid/tool' }, { type: 'text', text: '。' }],
      [{ type: 'strong', text: '内部事项' }, { type: 'text', text: '：示例私名、19900000001 ' },
        { type: 'text', text: '<private>' }, { type: 'text', text: '。' },
        { type: 'link', text: '例子', href: 'https://example.invalid/private' }],
      [{ type: 'text', text: '保留原始工作描述。' }],
    ],
  });
});

test('opt-in parsing restores nested hidden sections with their heading hierarchy', () => {
  const input = source.replace('## 教育经历', [
    ':::hidden', '## 私有板块', '### 私有公司 · 2020.01 - 2022.01', '::: hidden',
    '#### 下属项目', '- 内部公司工作', ':::', ':::', '', '## 教育经历',
  ].join('\n'));
  const result = parseResumeSource(input, { includeHidden: true });
  assert.ok(result.publish && result.fullDocument);
  assert.deepEqual(result.document.sections.map(section => section.title), ['工作经历', '教育经历']);
  assert.deepEqual(result.fullDocument.sections[1], {
    title: '私有板块',
    blocks: [
      { type: 'company', title: '私有公司', date: '2020.01 - 2022.01' },
      { type: 'project', title: '下属项目' },
      { type: 'list', items: [[{ type: 'text', text: '内部公司工作' }]] },
    ],
  });
});

test('unsupported hidden Markdown stays literal without consuming later visible sections', () => {
  const input = source.replace('## 教育经历', [
    '::: hidden', '[电话](tel:19900000001)', '', '<div>', '私有说明', ':::', '## 教育经历',
  ].join('\n'));
  const result = parseResumeSource(input, { includeHidden: true });
  assert.ok(result.publish && result.fullDocument);
  assert.deepEqual(result.fullDocument.sections[0].blocks.slice(-2), [
    { type: 'paragraph', content: [{ type: 'text', text: '[电话](tel:19900000001)' }] },
    { type: 'paragraph', content: [{ type: 'text', text: '<div>' }, { type: 'break' }, { type: 'text', text: '私有说明' }] },
  ]);
  assert.deepEqual(result.fullDocument.sections[1], result.document.sections[1]);
});

test('an empty hidden link label is restored as literal text', () => {
  const input = source.replace('## 教育经历', [
    '::: hidden', '[](https://example.invalid)', ':::', '', '## 教育经历',
  ].join('\n'));
  const result = parseResumeSource(input, { includeHidden: true });
  assert.ok(result.publish && result.fullDocument);
  assert.deepEqual(result.fullDocument.sections[0].blocks.at(-1), {
    type: 'paragraph', content: [{ type: 'text', text: '[](https://example.invalid)' }],
  });
});

test('opt-in parsing restores simple hidden lists written with blank lines', () => {
  const input = source.replace('## 教育经历', [
    '::: hidden', '- 第一项', '', '- 第二项', ':::', '', '## 教育经历',
  ].join('\n'));
  const result = parseResumeSource(input, { includeHidden: true });
  assert.ok(result.publish && result.fullDocument);
  assert.deepEqual(result.fullDocument.sections[0].blocks.at(-1), {
    type: 'list', items: [[{ type: 'text', text: '第一项' }], [{ type: 'text', text: '第二项' }]],
  });
});

test('an unchanged normalized document has no complete variant', () => {
  for (const input of [source, source.replace('## 教育经历', '::: hidden\n\n:::\n## 教育经历')]) {
    const result = parseResumeSource(input, { includeHidden: true });
    assert.ok(result.publish);
    assert.equal(Object.hasOwn(result, 'fullDocument'), false);
  }
});

test('opt-in parsing restores hidden introductory text before the first section', () => {
  const input = source.replace('## 工作经历', [
    '::: hidden', '补充简介。', ':::', '', '## 工作经历',
  ].join('\n'));
  const result = parseResumeSource(input, { includeHidden: true });
  assert.ok(result.publish && result.fullDocument);
  assert.deepEqual(result.fullDocument.intro, [
    ...result.document.intro, { type: 'break' }, { type: 'text', text: '补充简介。' },
  ]);
});

test('a hidden intro line preserves emphasis across both directive boundaries', () => {
  const input = source.replace('开发可靠的 **软件**，记录 *实践*。', [
    '**简介开头', '::: hidden', '隐藏简介续行', ':::', '简介结尾**',
  ].join('\n'));
  const result = parseResumeSource(input, { includeHidden: true });
  assert.ok(result.publish && result.fullDocument);
  assert.deepEqual(result.document.intro, [{ type: 'strong', text: '简介开头\n简介结尾' }]);
  assert.deepEqual(result.fullDocument.intro, [{ type: 'strong', text: '简介开头\n隐藏简介续行\n简介结尾' }]);
});

test('a hidden indented line remains inside its unordered list item', () => {
  const input = source.replace('- 保留原始工作描述。', [
    '- 保留原始工作描述。', '::: hidden', '  隐藏的同项续行。', ':::', '- 第三项。',
  ].join('\n'));
  const result = parseResumeSource(input, { includeHidden: true });
  assert.ok(result.publish && result.fullDocument);
  const list = result.fullDocument.sections[0].blocks[2];
  assert.ok(list.type === 'list');
  assert.deepEqual(list.items.slice(1), [
    [{ type: 'text', text: '保留原始工作描述。\n隐藏的同项续行。' }],
    [{ type: 'text', text: '第三项。' }],
  ]);
  assert.equal(result.fullDocument.sections[0].blocks.length, 3);
});

test('an unrelated hidden unsafe link keeps intact formatting elsewhere in the owner document', () => {
  const input = source
    .replace('开发可靠的 **软件**，记录 *实践*。', [
      '**简介开头', '::: hidden', '隐藏简介续行', ':::', '简介结尾**',
    ].join('\n'))
    .replace('- 保留原始工作描述。', [
      '- 保留原始工作描述。', '::: hidden', '  隐藏的同项续行。', ':::',
    ].join('\n'))
    .replace('## 教育经历', [
      '::: hidden', '[电话](tel:19900000001)', ':::', '', '## 教育经历',
    ].join('\n'));
  const result = parseResumeSource(input, { includeHidden: true });
  assert.ok(result.publish && result.fullDocument);
  assert.deepEqual(result.fullDocument.intro, [{ type: 'strong', text: '简介开头\n隐藏简介续行\n简介结尾' }]);
  const list = result.fullDocument.sections[0].blocks[2];
  assert.ok(list.type === 'list');
  assert.deepEqual(list.items[1], [{ type: 'text', text: '保留原始工作描述。\n隐藏的同项续行。' }]);
  assert.deepEqual(result.fullDocument.sections[0].blocks[3], {
    type: 'paragraph', content: [{ type: 'text', text: '[电话](tel:19900000001)' }],
  });
});

test('owner document validation allows private text with the same safe HTTPS links', () => {
  const result = parseResumeSource(source);
  assert.ok(result.publish);
  const privateText = { ...result.document, intro: [{ type: 'text', text: '示例私名 19900000001 <private>' }] };
  assert.throws(() => validateResumeDocument(privateText), /unsafe or empty public text/);
  validateResumeDocument(privateText, { allowPrivateText: true });
  for (const href of ['tel:19900000001', 'https://example.invalid/%3Cscript%3E']) {
    const withUnsafeLink = { ...result.document, intro: [{ type: 'link', text: '私有链接', href }] };
    assert.throws(() => validateResumeDocument(withUnsafeLink, { allowPrivateText: true }), /resume/);
  }
});


test('separate English Markdown inherits the public identity and isolates translated hidden blocks', () => {
  const chinese = parseResumeSource(source, { includeHidden: true });
  assert.ok(chinese.publish);
  const english = [
    '---', 'resumeVersion: 1', 'publish: true', 'exportName: Fixture(Harlan)', '---',
    '# 示例候选人 · Software Engineer', '',
    '[candidate@example.invalid](mailto:candidate@example.invalid)', '',
    'Public introduction.', '', '## Work Experience', '',
    '### Example Company · 2024.01 - Present', '',
    '::: hidden', 'PrivateEnglishResumeTestCanary.', ':::',
  ].join('\n');
  const result = parseEnglishResumeSource(english, chinese);
  assert.ok(result?.fullDocument);
  assert.equal(result.document.name, chinese.document.name);
  assert.equal(result.document.email, chinese.document.email);
  assert.equal(result.exportName, 'Fixture(Harlan)');
  assert.doesNotMatch(JSON.stringify(result.document), /Fixture/);
  assert.throws(() => parseEnglishResumeSource(english.replace('Fixture(Harlan)', 'Fixture/other'), chinese));
  assert.doesNotMatch(JSON.stringify(result.document), /PrivateEnglishResumeTestCanary/);
  assert.match(JSON.stringify(result.fullDocument), /PrivateEnglishResumeTestCanary/);
  assert.equal(parseEnglishResumeSource(english.replace('publish: true', 'publish: false'), chinese), null);
  assert.throws(() => parseEnglishResumeSource(english.replaceAll('candidate@example.invalid', 'other@example.invalid'), chinese));
  assert.throws(() => parseEnglishResumeSource(english.replace('Public introduction.', '示例私名'), chinese));
});
