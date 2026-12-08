// Lightweight regression: exercise the Dockerfile's actual rewrite loop on
// temporary launcher fixtures. No Docker, package installation or database I/O.
// Run with: node --test scripts/tests/test-postgres-image-security.test.mjs
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

const dockerfile = readFileSync(new URL('../../infrastructure/postgres/Dockerfile', import.meta.url), 'utf8');
const loop = dockerfile.match(/&& (for script in [\s\S]*?\bdone) \\/)?.[1];
assert.ok(loop, 'PostgreSQL launcher rewrite loop must exist');
// Keep every path used by the extracted loop inside a newly created fixture.
const rewrite = loop.replaceAll('/usr/local/bin/', './').replace(/\\\r?\n/g, ' ');
const gitShell = join(process.env.ProgramFiles || 'C:/Program Files', 'Git', 'usr', 'bin', 'sh.exe');
const shell = process.env.VMS_TEST_SH || (process.platform === 'win32' && existsSync(gitShell) ? gitShell : 'sh');
const entrypoint = 'docker-entrypoint.sh';
const helper = 'docker-ensure-initdb.sh';
// Upstream launch contract in both scripts:
// https://github.com/docker-library/postgres/blob/master/docker-ensure-initdb.sh
const launcher = '#!/usr/bin/env bash\nset -Eeuo pipefail\nexec gosu postgres "$BASH_SOURCE" "$@"\n';

function withFixture(files, check) {
  const temporaryRoot = resolve(tmpdir());
  const directory = mkdtempSync(join(temporaryRoot, 'vms-pg-security-'));
  try {
    for (const [name, contents] of Object.entries(files)) {
      writeFileSync(join(directory, name), contents);
    }
    const command = 'PATH=/usr/bin:/bin:$PATH\ncommand -v grep >/dev/null && command -v sed >/dev/null || exit 97\n' + rewrite;
    const result = spawnSync(shell, ['-c', command], {
      cwd: directory, encoding: 'utf8', timeout: 5000,
    });
    assert.ifError(result.error);
    check(result, directory);
  } finally {
    assert.equal(dirname(directory), temporaryRoot);
    assert.ok(basename(directory).startsWith('vms-pg-security-'));
    rmSync(directory, { recursive: true, force: true });
  }
}

test('rewrites both launchers and preserves the command arguments', () => {
  withFixture({ [entrypoint]: launcher, [helper]: launcher }, (result, directory) => {
    assert.equal(result.status, 0, result.stderr);
    for (const name of [entrypoint, helper]) {
      assert.equal(readFileSync(join(directory, name), 'utf8'), launcher.replace('exec gosu', 'exec su-exec'));
    }
  });
});

test('fails closed if an upstream launcher changes its privilege-drop command', () => {
  withFixture({ [entrypoint]: launcher, [helper]: launcher.replace('exec gosu postgres', 'exec gosu "$POSTGRES_USER"') }, result => {
    assert.equal(result.status, 1);
  });
});

test('fails closed if a launcher still references the removed binary', () => {
  withFixture({ [entrypoint]: launcher, [helper]: launcher + '/usr/local/bin/gosu nobody true\n' }, result => {
    assert.equal(result.status, 1);
  });
});

test('fails closed if an expected upstream launcher is missing', () => {
  withFixture({ [entrypoint]: launcher }, result => {
    assert.equal(result.status, 1);
  });
});
