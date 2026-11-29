'use strict';

const assert = require('node:assert/strict');
const { mock, test } = require('node:test');
const { mounts, validateContainer } = require('./penge-podman-hook');

const image = 'ubuntu:24.04@sha256:example';

test('accepts a pinned image without unsafe configuration', () => {
  assert.doesNotThrow(() => validateContainer({ image }, image));
});

for (const [field, value] of [
  ['userMountVolumes', [{ sourceVolumePath: '/srv/penge-runner/home' }]],
  ['createOptions', '--privileged'],
  ['portMappings', ['0.0.0.0:22:22']],
  ['registry', { password: 'probe-only' }],
]) {
  test(`rejects unsafe ${field}`, () => {
    assert.throws(() => validateContainer({ image, [field]: value }, image));
  });
}

test('rejects an unexpected or mutable image', () => {
  assert.throws(() => validateContainer({ image: 'ubuntu:24.04' }, image));
});

test('rejects mounting runner credentials or arbitrary host paths', () => {
  assert.throws(() => mounts([{
    sourceVolumePath: '/srv/penge-runner/home/actions-runner-2.338.2/.credentials',
    targetVolumePath: '/credentials',
    readOnly: true,
  }]));
});

test('rejects mounts that change the runner-controlled destination', () => {
  assert.throws(() => mounts([{
    sourceVolumePath: '/srv/penge-runner/home/actions-runner-2.338.2/_work',
    targetVolumePath: '/other',
    readOnly: false,
  }]));
});

test('omits the runner-injected Docker socket rather than mounting it', () => {
  assert.deepEqual(mounts([{
    sourceVolumePath: '/var/run/docker.sock',
    targetVolumePath: '/var/run/docker.sock',
    readOnly: false,
  }]), []);
});

test('allows a long-running job step to reach its job timeout', () => {
  const childProcess = require('node:child_process');
  const network = `penge-job-${'a'.repeat(32)}`;
  const hookPath = require.resolve('./penge-podman-hook');
  mock.method(childProcess, 'spawnSync', (_program, args, options) => {
    if (args.includes('inspect')) return { status: 0, stdout: network, stderr: '' };
    if (args.includes('exec') && options.timeout >= 60 * 60 * 1000)
      return { status: 0, stdout: '', stderr: '' };
    return { error: new Error('simulated long-step timeout') };
  });
  delete require.cache[hookPath];
  try {
    const { runStep } = require('./penge-podman-hook');
    assert.doesNotThrow(() => runStep({
      state: { container: 'b'.repeat(64), network },
      args: { entryPoint: 'true', workingDirectory: '/__w' },
    }));
  } finally {
    mock.restoreAll();
    delete require.cache[hookPath];
  }
});
