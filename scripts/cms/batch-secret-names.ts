import { readFile, appendFile } from 'node:fs/promises';
import { parseControl } from './control.ts';
import { readBatch } from './batch.ts';
import { requireValue } from './content.ts';

const root = process.env.HARLEN_PRIVATE_ROOT;
const eventFile = process.env.GITHUB_EVENT_PATH;
const output = process.env.GITHUB_OUTPUT;
requireValue(root && eventFile && output, 'Missing private batch workflow context');
const event = JSON.parse(await readFile(eventFile, 'utf8'));
const request = parseControl(JSON.parse(event.inputs.payload));
requireValue(request.operation === 'publish-batch', 'Invalid batch password lookup');
const { passwordIds } = readBatch(root, process.env.GITHUB_SHA, request.batchPath);
await appendFile(output, passwordIds.map((id, index) => 'slot_' + index + '=ARTICLE_PASSWORD_' + id.replaceAll('-', '_').toUpperCase() + '\n').join(''), 'utf8');
