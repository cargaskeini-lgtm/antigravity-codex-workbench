import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { checkpoint, restore, inventory, scopeDigest, violations } from './versions.mjs';

function fixture(t) {
  const base = fs.mkdtempSync(path.join(process.cwd(), '.versions-test-'));
  t.after(() => {
    assert.equal(path.dirname(base), process.cwd());
    assert.match(path.basename(base), /^\.versions-test-\w{6}$/);
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 });
  });
  const cwd = path.join(base, '项目');
  const ledger = path.join(base, 'ledger');
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    fs.writeFileSync(path.join(cwd, file), text);
  };
  write('app/file.txt', 'before');
  write('app/other.txt', 'unchanged');
  return { base, ledger, write, task: { task_id: 'task-1', cwd, scope: ['app'], deliverables: ['app/file.txt'] } };
}

test('restore creates an independent sibling containing only the requested immutable version', t => {
  const { ledger, task, write } = fixture(t);
  const baseline = checkpoint(ledger, task, 'baseline');
  assert.equal(baseline.files.length, 1);
  assert.match(baseline.files[0].sha256, /^[a-f0-9]{64}$/);
  write('app/file.txt', 'after');
  checkpoint(ledger, task, 'run_1');
  write('app/file.txt', 'current');
  for (const [id, body] of [['baseline', 'before'], ['run_1', 'after']]) {
    const { directory, files } = restore(ledger, task, id);
    assert.equal(path.dirname(directory), path.dirname(task.cwd));
    assert.notEqual(directory, task.cwd);
    assert.equal(files.length, 1);
    assert.deepEqual(fs.readdirSync(path.join(directory, 'app')), ['file.txt']);
    assert.equal(fs.readFileSync(path.join(directory, 'app/file.txt'), 'utf8'), body);
  }
  assert.equal(fs.readFileSync(path.join(task.cwd, 'app/file.txt'), 'utf8'), 'current');
  assert.throws(() => restore(ledger, task, '../baseline'));
  assert.throws(() => checkpoint(ledger, { ...task, task_id: '../bad' }, 'baseline'));
});

test('unsafe, missing, oversized and unowned files never become backups', t => {
  const { ledger, base, task, write } = fixture(t);
  write('app/.env', 'EXAMPLE=1');
  write('app/config.txt', 'api_key="example-key"');
  write('app/large.bin', '');
  fs.truncateSync(path.join(task.cwd, 'app/large.bin'), 128 * 1024 * 1024);
  fs.writeFileSync(path.join(base, 'outside.txt'), 'outside');
  fs.linkSync(path.join(base, 'outside.txt'), path.join(task.cwd, 'app/hard.txt'));
  fs.symlinkSync(base, path.join(task.cwd, 'app/junction'), 'junction');
  write('peer.txt', 'outside scope');
  task.deliverables = ['app/.env', 'app/config.txt', 'app/large.bin', 'app/hard.txt',
    'app/junction/outside.txt', 'app/missing', 'peer.txt', '../outside.txt', 'app/file.txt:stream'];
  const result = checkpoint(ledger, task, 'baseline');
  assert.equal(result.files.length, 0);
  assert.equal(result.skipped.length, task.deliverables.length);
  assert.throws(() => restore(ledger, task, 'baseline'));
});

test('explicit scope files are used when deliverables are empty and corrupted copies fail closed', t => {
  const { ledger, task } = fixture(t);
  task.scope = ['./app/file.txt', 'app/other.txt'];
  task.deliverables = [];
  assert.equal(checkpoint(ledger, task, 'baseline').files.length, 2);
  const dir = path.join(ledger, 'versions', task.task_id, 'baseline');
  fs.writeFileSync(path.join(dir, '0.bin'), 'forged');
  assert.throws(() => restore(ledger, task, 'baseline'), /integrity/);
});

test('scope and concurrent peer exclusions respect component boundaries', t => {
  const { task, write } = fixture(t);
  const before = JSON.parse(JSON.stringify(inventory(task.cwd)));
  write('app/file.txt', 'after!');
  write('peer/code.js', 'peer');
  write('app-extra/code.js', 'outside');
  write('peer-other.txt', 'outside');
  write('.git/index', 'ignored');
  write('node_modules/package/file', 'ignored');
  write('.env', 'EXAMPLE=DO_NOT_READ');
  fs.unlinkSync(path.join(task.cwd, 'app/other.txt'));
  const after = inventory(task.cwd);
  assert.equal(after.truncated, false);
  assert.doesNotMatch(JSON.stringify(after), /DO_NOT_READ|node_modules|\.git/);
  assert.deepEqual(violations(before, after, ['app/'], ['peer']), ['.env', 'app-extra/code.js', 'peer-other.txt']);
  assert.deepEqual(violations(before, after, ['.']), []);
  assert.ok(violations(before, after, []).includes('app/other.txt'));
  assert.ok(violations(before, after, []).includes('app/file.txt'));
});

test('invalid requests never prevent recovery of a valid file or replace an existing version', t => {
  const { task, ledger, write } = fixture(t);
  task.deliverables.push('../not-owned.txt');
  const original = checkpoint(ledger, task, 'baseline');
  write('app/file.txt', 'changed later');
  assert.deepEqual(checkpoint(ledger, task, 'baseline'), original);
  const restored = restore(ledger, task, 'baseline');
  assert.equal(fs.readFileSync(path.join(restored.directory, 'app/file.txt'), 'utf8'), 'before');
  const dir = path.join(ledger, 'versions', task.task_id, 'baseline');
  const manifest = path.join(dir, 'manifest.json');
  original.files[0].path = '../redirected.txt';
  fs.writeFileSync(manifest, JSON.stringify(original));
  assert.throws(() => restore(ledger, task, 'baseline'));
});

test('inventory warns when depth is exceeded and does not infer deletions from missing observations', t => {
  const { task, write } = fixture(t);
  const complete = scopeDigest(task.cwd, ['missing']);
  write('x/'.repeat(66) + 'deep.txt', 'deep');
  const data = inventory(task.cwd);
  assert.equal(data.truncated, true);
  assert.match(data.warning, /incomplete/i);
  assert.notEqual(scopeDigest(task.cwd, ['missing']), complete);
  assert.deepEqual(violations({ files: { a: 'v1', b: 'v1' } },
    { files: { b: 'v2', c: 'v1' }, truncated: true }, []), ['b', 'c']);
});

test('only explicit removal contracts flag undeclared in-scope deletions and exclude peers', () => {
  const before = { files: { 'app/old.txt': '1', 'app/keep.txt': '1', 'app/edit.txt': '1',
    'peer/a': '1', 'outside.txt': '1' } };
  const after = { files: { 'app/edit.txt': '2', 'app/new.txt': '2' } };
  const args = [before, after, ['app'], ['peer']];
  assert.deepEqual(violations(...args), ['outside.txt']);
  assert.deepEqual(violations(...args, []), ['app/keep.txt', 'app/old.txt', 'outside.txt']);
  assert.deepEqual(violations(...args, ['app', './app\\old.txt', 'outside.txt']), ['app/keep.txt', 'outside.txt']);
  assert.deepEqual(violations(before, after, ['.'], ['peer'], ['outside.txt']), ['app/keep.txt', 'app/old.txt']);
  assert.deepEqual(violations(before, { ...after, truncated: true }, ['.'], [], []), []);
});

test('non-Git scope digests are stable across scope ordering and unrelated changes', t => {
  const { task: { cwd }, write } = fixture(t);
  const digest = scope => scopeDigest(cwd, scope);
  const app = digest(['app']);
  const all = digest(['.']);
  assert.match(app, /^[a-f0-9]{64}$/);
  assert.equal(app, digest(['app/other.txt', 'app/file.txt']));
  write('app-sibling/a.txt', 'outside');
  assert.equal(app, digest(['./app/']));
  assert.notEqual(all, digest(['.']));
  write('app/new.txt', 'created');
  assert.notEqual(app, digest(['app']));
  fs.unlinkSync(path.join(cwd, 'app/new.txt'));
  assert.equal(app, digest(['app']));
  write('app/file.txt', 'content changed');
  assert.notEqual(app, digest(['app']));
});

test('ledger redirects are refused before a copy can escape', t => {
  const { task, ledger, base } = fixture(t);
  fs.mkdirSync(ledger);
  fs.symlinkSync(base, path.join(ledger, 'versions'), 'junction');
  assert.throws(() => checkpoint(ledger, task, 'baseline'), /linked/);
  assert.equal(fs.existsSync(path.join(base, task.task_id)), false);
});
