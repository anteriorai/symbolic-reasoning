import { it } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';

// The runtime targets browsers first, so the build must not reach for Node.
it('uses no Node-only modules or globals', async () => {
  const dist = new URL('../dist/', import.meta.url);
  const files = (await readdir(dist, { recursive: true })).filter(file => file.endsWith('.js'));
  for (const file of files) {
    const source = await readFile(new URL(file, dist), 'utf8');
    assert.doesNotMatch(source, /from ['"](node:|fs|path|os|child_process)|\bprocess\.|\bBuffer\b|\brequire\(/, file);
  }
});
