import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createTrial, snapshot } from './trial.mjs';

function fixture(t) {
  const base = fs.mkdtempSync(path.join(process.cwd(), '.trial-test-'));
  t.after(() => {
    assert.equal(path.dirname(base), process.cwd());
    assert.match(path.basename(base), /^\.trial-test-\w{6}$/);
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 });
  });
  const cwd = path.join(base, '项目 & repo');
  fs.mkdirSync(cwd);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args],
    { cwd, windowsHide: true, encoding: 'utf8',
      env: { ...env, GIT_CONFIG_GLOBAL: path.join(base, 'empty-config') } }).trim();
  const write = (name, text) => fs.writeFileSync(path.join(cwd, name), text);
  const init = () => {
    git('init', '-q');
    git('config', 'core.autocrlf', 'false');
    write('main.txt', 'first\n');
    write('.env', 'SAMPLE=DO_NOT_SHOW\n');
    git('add', '-f', 'main.txt', '.env');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
      'commit', '--no-gpg-sign', '-qm', 'fixture');
  };
  return { cwd, git, init, write, base };
}

test('trial requires a clean repository root with a commit', t => {
  const { cwd, git, init, write, base } = fixture(t);
  git('init', '-q');
  assert.throws(() => createTrial(cwd, 'trial'), /commit/i);
  init();
  const child = path.join(cwd, 'child');
  fs.mkdirSync(child);
  assert.throws(() => createTrial(child, 'trial'), /root/i);
  assert.throws(() => createTrial(cwd, '../bad & echo nope'), /task/i);
  write('new.txt', 'new');
  assert.throws(() => createTrial(cwd, 'trial'), /clean/i);
  git('add', 'new.txt');
  assert.throws(() => createTrial(cwd, 'trial'), /clean/i);
  assert.deepEqual(fs.readdirSync(base), [path.basename(cwd)]);
});

test('unique detached siblings keep original work and HEAD intact', t => {
  const { cwd, git, init, write } = fixture(t);
  init();
  const head = git('rev-parse', 'HEAD');
  const one = createTrial(cwd, 'task-1');
  const two = createTrial(cwd, 'task-1');
  assert.notEqual(one, two);
  assert.equal(path.dirname(one), path.dirname(cwd));
  assert.equal(git('-C', one, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD');
  fs.writeFileSync(path.join(one, 'main.txt'), 'edited\n');
  assert.equal(fs.readFileSync(path.join(cwd, 'main.txt'), 'utf8'), 'first\n');
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(git('rev-parse', 'HEAD'), head);
  assert.match(snapshot(one).git.diff, /edited/);
  write('main.txt', 'changed');
  assert.throws(() => createTrial(cwd, 'trial'), /clean/i);
});

test('snapshot includes staged, unstaged and untracked paths with bounded evidence', t => {
  const { cwd, git, init, write } = fixture(t);
  init();
  write('main.txt', 'second\n');
  write('staged.txt', 'staged line\n');
  git('add', 'staged.txt');
  write('.env', 'EXAMPLE=NEVER_DISPLAY\n');
  write('新 文件.txt', 'draft');
  const data = snapshot(cwd, ['新 文件.txt', '.env', 'main.txt', 'staged.txt']);
  assert.match(data.git.diff, /second/);
  assert.match(data.git.diff, /staged line/);
  assert.match(data.git.diff_stat, /main.txt/);
  assert.match(JSON.stringify(data.git.status), /新 文件.txt/);
  assert.doesNotMatch(JSON.stringify(data), /DO_NOT_SHOW|NEVER_DISPLAY/);
  assert.equal(data.artifacts[0].sha256, createHash('sha256').update('draft').digest('hex'));
  assert.ok(data.artifacts[1].skipped);
  write('main.txt', '长\t"字\n'.repeat(20000));
  const large = snapshot(cwd, Array(500).fill('main.txt'));
  assert.equal(large.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(large)) <= 16384);
});

test('parallel tasks only see changes inside their exact files or directory trees', t => {
  const { cwd, init, write, git } = fixture(t);
  init();
  fs.mkdirSync(path.join(cwd, 'app', 'sub'), { recursive: true });
  write('app/sub/owned.txt', 'owned line\n');
  git('add', 'app/sub/owned.txt');
  write('app/new.txt', 'owned draft\n');
  write('main.txt', 'other task\n');
  const own = snapshot(cwd, ['app/']);
  assert.match(own.git.diff, /owned line/);
  assert.match(own.git.diff_stat, /owned.txt/);
  assert.ok(own.git.status.includes('?? app/new.txt'));
  assert.doesNotMatch(JSON.stringify(own), /main.txt|other task/);
  write('main.txt', 'peer update\n');
  write('app-extra.txt', 'peer staged\n');
  git('add', 'app-extra.txt');
  write('peer.txt', 'peer draft\n');
  assert.deepEqual(snapshot(cwd, ['app/']), own);
  const single = snapshot(cwd, ['main.txt']);
  assert.match(single.git.diff, /peer update/);
  assert.doesNotMatch(JSON.stringify(single), /app-extra|peer.txt|owned|new.txt/);
  const full = snapshot(cwd, []);
  assert.match(full.git.diff, /owned line/);
  assert.match(full.git.diff, /peer staged/);
  assert.match(full.git.diff, /peer update/);
  fs.unlinkSync(path.join(cwd, 'main.txt'));
  assert.match(snapshot(cwd, ['main.txt']).git.diff, /deleted file/);
  const blocked = snapshot(cwd, ['../', '.env', '.git/config']);
  assert.deepEqual(blocked.git.status, []);
  assert.equal(blocked.git.diff, '');
  assert.equal(blocked.git.diff_stat, '');
});

test('non-Git snapshot skips unsafe paths, junctions, hardlinks and large files', t => {
  const { cwd, base, write } = fixture(t);
  // Stop Git discovery in case the test suite itself is run inside a checkout.
  write('.git', 'invalid gitdir');
  write('ok.txt', 'ok');
  const outside = path.join(base, 'outside.txt');
  fs.writeFileSync(outside, 'outside');
  fs.symlinkSync(base, path.join(cwd, 'junction'), 'junction');
  fs.linkSync(outside, path.join(cwd, 'alias.txt'));
  write('big', '');
  fs.truncateSync(path.join(cwd, 'big'), 100 * 1024 * 1024);
  const data = snapshot(cwd, ['../outside.txt', outside, 'junction/outside.txt',
    'alias.txt', '.git/config', 'id_rsa', 'big', 'missing', 'ok.txt']);
  assert.equal(data.git, null);
  assert.ok(data.artifacts.slice(0, -1).every(a => a.skipped && !a.sha256));
  assert.equal(data.artifacts.at(-1).size, 2);
});

test('subdirectory snapshots stay within cwd and suppress inline credentials', t => {
  const { cwd, init, write, git } = fixture(t);
  init();
  const sub = path.join(cwd, 'nested');
  fs.mkdirSync(sub);
  write('main.txt', 'outside');
  write('nested/code.js', 'const answer = 42;\n');
  git('add', 'nested/code.js');
  const data = snapshot(sub, ['code.js']);
  assert.match(data.git.diff, /answer = 42/);
  assert.doesNotMatch(JSON.stringify(data), /outside|main.txt/);
  assert.match(snapshot(cwd).git.diff, /answer = 42/);
  write('nested/code.js', 'const apiKey = "SENSITIVE";\n');
  const redacted = snapshot(sub);
  assert.doesNotMatch(JSON.stringify(redacted), /SENSITIVE/);
  assert.equal(redacted.git.truncated, true);
});

test('staged contents are visible before the first commit', t => {
  const { cwd, git, write } = fixture(t);
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  write('new.txt', 'initial contents\n');
  git('add', 'new.txt');
  const data = snapshot(cwd);
  assert.equal(data.git.head, null);
  assert.match(data.git.diff, /initial contents/);
});
