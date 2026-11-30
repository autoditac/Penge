'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const runner = '/srv/penge-runner/home/actions-runner-2.338.2';
const work = path.join(runner, '_work');
const external = path.join(runner, 'externals');
const postgres = 'postgres:17-alpine@sha256:c7526c0f6c3f30260a563d7bcf8ad778effac59a44f8ffa86678c35418338609';
const jobImage = 'ubuntu:24.04@sha256:562111b88caa79c71391c0c4d3c2114a7d5c35915c20561fd893cb1e07929e6b';
const idPattern = /^[0-9a-f]{64}$/;
const networkPattern = /^penge-job-[0-9a-f]{32}$/;
const instanceLabel = 'penge.runner.instance=nas-podman-v1';
const node = '/__e/node24/bin/node';
const stepWrapper = `
const fs = require('node:fs');
const {spawnSync} = require('node:child_process');
const input = JSON.parse(fs.readFileSync(0, 'utf8'));
const env = {...process.env, ...input.environmentVariables};
if (input.prependPath.length) env.PATH = input.prependPath.join(':') + ':' + env.PATH;
const result = spawnSync(input.entryPoint, input.entryPointArgs, {
  cwd: input.workingDirectory, env, stdio: ['ignore', 'inherit', 'inherit']
});
if (result.error) { console.error(result.error.message); process.exit(1); }
process.exit(result.status === null ? 1 : result.status);
`;

function command(args, options = {}) {
  const result = spawnSync('/usr/bin/podman', ['--cgroup-manager=cgroupfs', ...args], {
    encoding: 'utf8',
    timeout: 1800000,
    maxBuffer: 8 * 1024 * 1024,
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`podman ${args[0]} failed: ${result.stderr || result.status}`);
  return result.stdout ? result.stdout.trim() : '';
}

function mounts(volumes) {
  const allowed = new Map([
    [work, '/__w'],
    [external, '/__e'],
    [path.join(work, '_temp'), '/__w/_temp'],
    [path.join(work, '_actions'), '/__w/_actions'],
    [path.join(work, '_tool'), '/__w/_tool'],
    [path.join(work, '_temp/_github_home'), '/github/home'],
    [path.join(work, '_temp/_github_workflow'), '/github/workflow'],
  ]);
  return volumes.filter((volume) => !(
    volume.sourceVolumePath === '/var/run/docker.sock'
    && volume.targetVolumePath === '/var/run/docker.sock'
    && volume.readOnly === false
  )).map((volume) => {
    const source = volume.sourceVolumePath;
    if (!allowed.has(source) || allowed.get(source) !== volume.targetVolumePath) {
      const error = new Error('Rejected unexpected system mount');
      error.mount = { source, target: volume.targetVolumePath, readOnly: volume.readOnly };
      throw error;
    }
    if (fs.realpathSync(source) !== source)
      throw new Error('Rejected symlinked system mount');
    if (source === external && !volume.readOnly)
      throw new Error('Runner externals must be read-only');
    return ['-v', `${source}:${volume.targetVolumePath}:${volume.readOnly ? 'ro,z' : 'rw,z'}`];
  }).flat();
}

function validateContainer(container, image) {
  if (!container || container.image !== image) throw new Error('Unexpected image');
  if (container.registry) throw new Error('Private registries are not supported');
  if (container.createOptions) throw new Error('Container options are not supported');
  if (container.userMountVolumes?.length) throw new Error('User mounts are not supported');
  if (container.portMappings?.length) throw new Error('Published ports are not supported');
}

function imageReference(image) {
  if (image !== jobImage && image !== postgres) throw new Error('Unexpected image');
  return `docker.io/library/${image}`;
}

function remove(state) {
  if (!state || !networkPattern.test(state.network)) throw new Error('Invalid job state');
  for (const id of [state.container, ...(state.services || [])].filter(Boolean)) {
    if (!idPattern.test(id)) throw new Error('Invalid container ID');
    const label = command(['inspect', '--format', '{{index .Config.Labels "penge.runner.job"}}', id]);
    if (label !== state.network) throw new Error('Container is not owned by this job');
    command(['rm', '-f', id]);
  }
  const label = command(['network', 'inspect', '--format', '{{index .Labels "penge.runner.job"}}', state.network]);
  if (label !== state.network) throw new Error('Network is not owned by this job');
  command(['network', 'rm', state.network]);
}

function removeStaleJobs() {
  const containers = command(['ps', '-aq', '--no-trunc', '--filter', `label=${instanceLabel}`]);
  for (const id of containers.split('\n').filter(Boolean)) {
    if (!idPattern.test(id)) throw new Error('Invalid stale container ID');
    const network = command(['inspect', '--format', '{{index .Config.Labels "penge.runner.job"}}', id]);
    if (!networkPattern.test(network)) throw new Error('Invalid stale container label');
    command(['rm', '-f', id]);
  }
  const networks = command(['network', 'ls', '--filter', `label=${instanceLabel}`, '--format', '{{.Name}}']);
  for (const network of networks.split('\n').filter(Boolean)) {
    if (!networkPattern.test(network)) throw new Error('Invalid stale network name');
    const label = command(['network', 'inspect', '--format', '{{index .Labels "penge.runner.job"}}', network]);
    if (label !== network) throw new Error('Invalid stale network label');
    command(['network', 'rm', network]);
  }
}

function prepare(input) {
  const container = input.args.container;
  const services = input.args.services || [];
  validateContainer(container, jobImage);
  if (services.length > 1) throw new Error('Only one PostgreSQL service is supported');
  for (const service of services) validateContainer(service, postgres);
  const mountArgs = mounts(container.systemMountVolumes || []);
  removeStaleJobs();
  const network = `penge-job-${crypto.randomBytes(16).toString('hex')}`;
  const state = { network, services: [] };
  command(['network', 'create', '--label', instanceLabel, '--label', `penge.runner.job=${network}`, '--subnet', '100.96.75.0/24', network]);
  try {
    state.container = command([
      'create', '--label', instanceLabel, '--label', `penge.runner.job=${network}`, '--network', network,
      ...mountArgs, '--workdir', container.workingDirectory, '--entrypoint', 'tail',
      imageReference(container.image), '-f', '/dev/null',
    ]);
    command(['start', state.container]);
    for (const service of services) {
      const env = service.environmentVariables || {};
      const keys = Object.keys(env);
      if (keys.some((key) => !['POSTGRES_USER', 'POSTGRES_PASSWORD', 'POSTGRES_DB'].includes(key)))
        throw new Error('Unsupported PostgreSQL environment variable');
      const args = ['create', '--label', instanceLabel, '--label', `penge.runner.job=${network}`, '--network', network,
        '--network-alias', 'postgres', '--tmpfs', '/var/lib/postgresql/data:rw,noexec,nosuid,size=1g'];
      for (const key of keys) args.push('--env', key);
      args.push(imageReference(service.image));
      const id = command(args, { env: { ...process.env, ...env } });
      state.services.push(id);
      command(['start', id]);
      let ready = false;
      for (let attempt = 0; attempt < 30; attempt++) {
        const check = spawnSync('/usr/bin/podman', ['--cgroup-manager=cgroupfs', 'exec', id, 'pg_isready'], {
          encoding: 'utf8', timeout: 15000,
        });
        if (check.status === 0) { ready = true; break; }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
      }
      if (!ready) throw new Error('PostgreSQL service did not become ready');
    }
    const response = {
      state,
      isAlpine: false,
      context: {
        container: { id: state.container, network },
        services: state.services.map((id) => ({ id, network, ports: {} })),
      },
    };
    fs.writeFileSync(input.responseFile, JSON.stringify(response));
  } catch (error) {
    try { remove(state); } catch (cleanupError) {
      console.error(`Job cleanup failed: ${cleanupError.message}`);
    }
    throw error;
  }
}

function runStep(input) {
  if (!input.state || !idPattern.test(input.state.container) || !networkPattern.test(input.state.network))
    throw new Error('Invalid job state');
  const label = command(['inspect', '--format', '{{index .Config.Labels "penge.runner.job"}}', input.state.container]);
  if (label !== input.state.network) throw new Error('Container is not owned by this job');
  const args = input.args;
  const payload = JSON.stringify({
    entryPoint: args.entryPoint,
    entryPointArgs: args.entryPointArgs || [],
    workingDirectory: args.workingDirectory,
    prependPath: args.prependPath || [],
    environmentVariables: args.environmentVariables || {},
  });
  command(['exec', '-i', input.state.container, node, '-e', stepWrapper], {
    input: payload, stdio: ['pipe', 'inherit', 'inherit'],
    timeout: 2 * 60 * 60 * 1000,
  });
}

function main(input) {
  switch (input.command) {
    case 'prepare_job': return prepare(input);
    case 'run_script_step': return runStep(input);
    case 'cleanup_job': return input.state ? remove(input.state) : removeStaleJobs();
    default: throw new Error(`Unsupported hook command: ${input.command}`);
  }
}

if (require.main === module) {
  try {
    main(JSON.parse(fs.readFileSync(0, 'utf8')));
  } catch (error) {
    if (error.mount) fs.writeFileSync('/srv/penge-runner/home/hook-rejected-mount.json',
      JSON.stringify(error.mount), { mode: 0o600 });
    console.error(`Container hook failed: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { imageReference, mounts, runStep, validateContainer };
