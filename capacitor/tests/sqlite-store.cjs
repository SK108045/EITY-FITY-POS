'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

test('SQLite records survive restart, imports are guarded and writes are compare-and-set', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'oraforge-sqlite-'));
  const previous = process.env.POS_DATA_DIR;
  process.env.POS_DATA_DIR = dir;
  const storePath = path.resolve(__dirname, '../sqlite-store.js');

  try {
    const store = require(storePath);
    assert.equal(store.stats().record_count, 0);

    const imported = store.importIfEmpty([
      ['shop:retail:settings', { business_name: 'Legacy Shop' }],
      ['shop:retail:orders', [{ id: 1, status: 'paid' }]]
    ]);
    assert.deepEqual(imported, { imported: true, record_count: 2 });

    const ignored = store.importIfEmpty([
      ['shop:retail:settings', { business_name: 'Must Not Replace' }]
    ]);
    assert.equal(ignored.imported, false);
    assert.equal(store.getRecord('shop:retail:settings').value.business_name, 'Legacy Shop');

    const current = store.getRecord('shop:retail:settings');
    assert.equal(current.revision, 1);
    assert.deepEqual(store.compareAndSet('shop:retail:settings', 0, { business_name: 'Stale' }), {
      ok: false, revision: 1
    });
    assert.deepEqual(store.compareAndSet('shop:retail:settings', 1, { business_name: 'Updated Shop' }), {
      ok: true, revision: 2
    });

    assert.throws(() => store.replaceRecords([
      ['duplicate:key', 1],
      ['duplicate:key', 2]
    ]), /duplicate key/i);
    assert.equal(store.getRecord('shop:retail:settings').value.business_name, 'Updated Shop');
    assert.equal(store.exportRecords().length, 2);

    const childScript = `const store=require(${JSON.stringify(storePath)}); process.stdout.write(JSON.stringify(store.getRecord('shop:retail:settings')));`;
    const child = execFileSync(process.execPath, ['-e', childScript], {
      env: { ...process.env, POS_DATA_DIR: dir, NODE_NO_WARNINGS: '1' },
      encoding: 'utf8'
    });
    assert.equal(JSON.parse(child).value.business_name, 'Updated Shop');

    const file = await fs.stat(path.join(dir, 'pos.sqlite3'));
    assert.ok(file.size > 0);
  } finally {
    if (previous === undefined) delete process.env.POS_DATA_DIR;
    else process.env.POS_DATA_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true });
  }
});
