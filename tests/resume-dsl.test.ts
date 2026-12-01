import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseResumeSource, validateResumeDocument } from '../src/lib/resume-dsl.ts';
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
