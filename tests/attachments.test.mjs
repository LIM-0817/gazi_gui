import test from 'node:test';
import assert from 'node:assert/strict';
import { loadAttachments } from '../src/utils/attachments.ts';

function file(relativePath, content) {
  const f = new File([content], relativePath.split('/').at(-1));
  Object.defineProperty(f, 'webkitRelativePath', { value: relativePath });
  return f;
}

test('folder attachments omit credential files, private keys and generated output', async () => {
  const files = [
    file('repo/.env.local', 'secret value'),
    file('repo/.ssh/config', 'secret value'),
    file('repo/private.txt', '-----BEGIN PRIVATE KEY-----'),
    file('repo/credentials.json', 'secret value'),
    file('repo/node_modules/lib/index.ts', 'generated code'),
    file('repo/src/auth.ts', 'export const ready = true;'),
  ];
  const [attachment] = await loadAttachments(files, true, []);
  assert.match(attachment.content, /export const ready/);
  assert.doesNotMatch(attachment.content, /secret value|PRIVATE KEY|generated code|\.env|credentials\.json/);
  assert.match(attachment.metaLabel, /1 of 6/);
});

test('a blocked file fails the whole batch and attachments have size and count limits', async () => {
  const safe = file('note.txt', 'hello');
  await assert.rejects(loadAttachments([safe, file('.npmrc', 'test')], false, []), /credentials/);
  await assert.rejects(loadAttachments([safe, file('bin', '\0')], false, []), /text files/);
  await assert.rejects(loadAttachments(Array(25).fill(safe), false, []), /24/);
  await assert.rejects(loadAttachments([safe], false, [{ content: 'x'.repeat(160000) }]), /160,000/);
  const [truncated] = await loadAttachments([file('large.txt', 'y'.repeat(40000))], false, []);
  assert.match(truncated.content, /Truncated/);
});
