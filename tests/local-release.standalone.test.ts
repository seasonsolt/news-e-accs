import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const target = '1'.repeat(40);
const previous = '2'.repeat(40);
const update = readFileSync(new URL('../deploy/update.sh', import.meta.url), 'utf8');
const realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
// The release fixtures never read the machine's own git config; a test gives the repository its own (`config`).
const isolatedGit = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
function run(options: { fails?: boolean; missingBase?: boolean; offMain?: boolean; status?: boolean; rollback?: boolean; core?: boolean; models?: boolean;
  args?: string[]; env?: Record<string, string>; config?: Record<string, string> } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'local-release-test-'));
  mkdirSync(path.join(root, 'bin'));
  const script = (name: string, body: string) => writeFileSync(path.join(root, name), '#!/usr/bin/env bash\nset -eu\n' + body, { mode: 0o755 });
  writeFileSync(path.join(root, 'update.sh'), update);
  writeFileSync(path.join(root, 'remote.sh'), '# fixture, never connects to a server\n');
  spawnSync(realGit, ['init', '-q', root], { env: { ...process.env, ...isolatedGit } });
  for (const [key, value] of Object.entries(options.config ?? {})) spawnSync(realGit, ['-C', root, 'config', key, value], { env: { ...process.env, ...isolatedGit } });
  // Reading settings is real git; fetching, resolving and logging are fixtures.
  script('bin/git', `case "$*" in
  *" config "*) exec "${realGit}" "$@" ;;
  *merge-base*) exit ${options.offMain ? 1 : 0} ;;
  *rev-parse*) echo ${target} ;;
  *log*) echo fixture ;;
esac\n`);
  script('bin/ssh', `printf '%s\\n' "$*" >> "$RESULT/ssh"
case "$*" in
  *status*) if [ -e "$RESULT/deployed" ]; then echo '==> live: ${target}'; else echo '==> live: ${options.missingBase ? 'none' : previous}'; fi
    echo '==> worker role: ${options.core ? 'core' : 'all'}' ;;
  *deploy*|*rollback*) echo "$*" > "$RESULT/deployed" ;;
esac\n`);
  script('models.sh', `echo "$*" > "$RESULT/models"\n`);
  script('verify.sh', `printf '%s\\n' "$@" > "$RESULT/checked"\nexit ${options.fails ? 1 : 0}\n`);
  try {
    const environment: NodeJS.ProcessEnv = { ...process.env, ...isolatedGit, PATH: `${root}/bin:${process.env.PATH}`, RESULT: root, SKIP_CI: '1', MODELS_UPDATE: options.models ? path.join(root, 'models.sh') : '', ...options.env };
    if (!options.env?.HOST) delete environment.HOST;
    if (!options.env?.DEPLOY_TARGET) delete environment.DEPLOY_TARGET;
    const result = spawnSync('bash', [path.join(root, 'update.sh'), ...(options.args ?? (options.status ? ['--status'] : options.rollback ? ['--rollback'] : []))], {
      env: environment, encoding: 'utf8',
    });
    const read = (name: string) => existsSync(path.join(root, name)) ? readFileSync(path.join(root, name), 'utf8') : null;
    return { status: result.status, checked: read('checked'), deployed: read('deployed'), models: read('models'), stderr: result.stderr,
      ssh: (read('ssh') ?? '').split('\n').filter(Boolean) };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('deployment validates the exact target against the live release before switching', () => {
  const result = run();
  assert.equal(result.status, 0);
  assert.equal(result.checked, `${target}\n${previous}\n`);
  assert.match(result.deployed!, new RegExp(`deploy ${target}`));
});
test('failed checks cannot deploy, including with the retired SKIP_CI variable', () => {
  const result = run({ fails: true });
  assert.notEqual(result.status, 0);
  assert.equal(result.deployed, null);
});
test('unknown live release and commits outside main cannot reach verification or deployment', () => {
  for (const options of [{ missingBase: true }, { offMain: true }]) {
    const result = run(options);
    assert.notEqual(result.status, 0);
    assert.equal(result.checked, null);
    assert.equal(result.deployed, null);
  }
});
test('read-only production status does not need Docker or release checks', () => {
  const result = run({ status: true });
  assert.equal(result.status, 0);
  assert.equal(result.checked, null);
  assert.equal(result.deployed, null);
});
test('a site whose model work runs elsewhere switches that worker to the live build after a deploy or rollback, and needs the command to start', () => {
  const missing = run({ core: true });
  assert.notEqual(missing.status, 0);
  assert.equal(missing.checked, null, 'refused before the release checks');
  assert.equal(missing.deployed, null);
  const deployed = run({ core: true, models: true });
  assert.equal(deployed.status, 0);
  assert.equal(deployed.models, `${target}\n`);
  const rolledBack = run({ core: true, models: true, rollback: true });
  assert.equal(rolledBack.status, 0);
  assert.match(rolledBack.deployed!, /rollback/);
  assert.equal(rolledBack.models, `${target}\n`, 'the build the server reports live after the rollback');
  assert.equal(run({ rollback: true, core: true }).deployed, null);
  assert.equal(run().models, null, 'a single worker needs no command');
});

// 12-08 the origin moved to a launchd host while --stats still read the stopped systemd one: every count was 0.
const launchdStats = /^-x origin-fixture cd ~\/eacc-site\/current && \/opt\/homebrew\/opt\/node@24\/bin\/node --env-file="\$HOME\/\.config\/eacc-site\/env" scripts\/site-stats\.ts (7|30|90)$/;
test('statistics from a launchd origin run its live build once, read-only, with the service environment', () => {
  for (const [args, days] of [[['--stats', '7'], '7'], [['--stats'], '30'], [['--stats', '90'], '90']] as const) {
    const result = run({ args: [...args], env: { DEPLOY_TARGET: 'launchd', HOST: 'origin-fixture' } });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.ssh.length, 1, 'one connection, nothing else');
    assert.match(result.ssh[0]!, launchdStats);
    assert.equal(result.ssh[0]!.match(launchdStats)![1], days);
    assert.equal(result.checked, null);
    assert.equal(result.deployed, null);
  }
});
test('statistics days are checked on this machine before anything is sent to a server', () => {
  for (const days of ['7; rm -rf x', '8', '07', '7\n', '$(id)']) {
    for (const env of [{ DEPLOY_TARGET: 'launchd', HOST: 'origin-fixture' }, { DEPLOY_TARGET: 'systemd', HOST: 'origin-fixture' }]) {
      const result = run({ args: ['--stats', days], env });
      assert.notEqual(result.status, 0, days);
      assert.match(result.stderr, /7, 30 or 90/);
      assert.deepEqual(result.ssh, [], `${JSON.stringify(days)} must not reach ssh`);
    }
  }
});
test('the current origin comes from the environment, else from this machine\'s git config, else the old server', () => {
  const configured = { 'eacc.deployTarget': 'launchd', 'eacc.deployHost': 'origin-fixture' };
  const systemdStats = (host: string) => `-x ${host} bash -s -- stats 7`;
  const cases: Array<[string, Parameters<typeof run>[0], (ssh: string) => void]> = [
    ['git config alone', { config: configured }, (ssh) => assert.match(ssh, launchdStats)],
    ['HOST in the environment ignores the git config', { config: configured, env: { HOST: 'other-fixture' } }, (ssh) => assert.equal(ssh, systemdStats('other-fixture'))],
    ['DEPLOY_TARGET in the environment ignores the git config', { config: configured, env: { DEPLOY_TARGET: 'systemd' } }, (ssh) => assert.equal(ssh, systemdStats('dmit'))],
    ['both in the environment', { config: configured, env: { DEPLOY_TARGET: 'launchd', HOST: 'origin-fixture' } }, (ssh) => assert.match(ssh, launchdStats)],
    ['neither', {}, (ssh) => assert.equal(ssh, systemdStats('dmit'))],
    ['empty git config', { config: { 'eacc.deployTarget': '', 'eacc.deployHost': '' } }, (ssh) => assert.equal(ssh, systemdStats('dmit'))],
  ];
  for (const [name, options, check] of cases) {
    const result = run({ ...options, args: ['--stats', '7'] });
    assert.equal(result.status, 0, `${name}: ${result.stderr}`);
    assert.equal(result.ssh.length, 1, name);
    check(result.ssh[0]!);
  }
  // Every command goes to the same place.
  const status = run({ config: configured, status: true });
  assert.deepEqual(status.ssh, ['-x origin-fixture ~/eacc-site/bin/update --status']);
  const deployed = run({ config: configured });
  assert.equal(deployed.status, 0, deployed.stderr);
  assert.equal(deployed.checked, `${target}\n${previous}\n`);
  assert.ok(deployed.ssh.length > 0 && deployed.ssh.every((call) => call.startsWith('-x origin-fixture ~/eacc-site/bin/update ')), deployed.ssh.join('\n'));
  assert.equal(deployed.ssh.at(-1), `-x origin-fixture ~/eacc-site/bin/update ${target}`);
});

const remoteScript = fileURLToPath(new URL('../deploy/remote.sh', import.meta.url));
function remoteStats(apiRunning: boolean) {
  const root = mkdtempSync(path.join(tmpdir(), 'remote-stats-test-'));
  mkdirSync(path.join(root, 'bin'));
  const script = (name: string, body: string) => writeFileSync(path.join(root, name), '#!/usr/bin/env bash\nset -eu\n' + body, { mode: 0o755 });
  script('bin/systemctl', `case "$*" in *is-active*eacc-api*) exit ${apiRunning ? 0 : 3} ;; *) echo "unexpected systemctl $*" >&2; exit 1 ;; esac\n`);
  script('bin/sudo', `printf '%s\\n' "$*" >> "$RESULT/sudo"\necho 'Site statistics, last 7 days (fixture)'\n`);
  try {
    const result = spawnSync('bash', [remoteScript, 'stats', '7'], { env: { ...process.env, PATH: `${root}/bin:${process.env.PATH}`, RESULT: root, ROOT: root }, encoding: 'utf8' });
    const sudo = existsSync(path.join(root, 'sudo')) ? readFileSync(path.join(root, 'sudo'), 'utf8') : null;
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, sudo };
  } finally { rmSync(root, { recursive: true, force: true }); }
}
test('a systemd host whose api is stopped refuses to print statistics and says how to name the current origin', () => {
  const stopped = remoteStats(false);
  assert.notEqual(stopped.status, 0);
  assert.equal(stopped.stdout, '');
  assert.equal(stopped.sudo, null, 'nothing is read from its database');
  assert.match(stopped.stderr, /not the current origin/);
  assert.match(stopped.stderr, /DEPLOY_TARGET/);
  assert.match(stopped.stderr, /eacc\.deployHost/);
  const live = remoteStats(true);
  assert.equal(live.status, 0, live.stderr);
  assert.match(live.sudo!, /scripts\/site-stats\.ts 7/);
  assert.match(live.stdout, /Site statistics/);
});
