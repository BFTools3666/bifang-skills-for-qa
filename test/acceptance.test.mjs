import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAcceptance, defaultStageConfiguration } from '../.agents/skills/bifang-qa/scripts/acceptance.mjs';
import { inspectAppUpdate } from '../.agents/skills/bifang-qa/scripts/app-update.mjs';
import { inspectDatabaseMigration } from '../.agents/skills/bifang-qa/scripts/database-migration.mjs';
import { evidenceFiles, readReleaseGates } from '../.agents/skills/bifang-qa/scripts/evidence.mjs';
import { digest } from '../.agents/skills/bifang-qa/scripts/files.mjs';

const capability = 'example.adapter';
const unit = { cwd: '.', command: 'node', reporter: 'tap', args: ['--test', '--test-reporter=tap', 'unit.mjs'] };
const reports = [{ capability, unit }];

function fixture(t, spawnStage) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'bifang-qa-acceptance-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = path.join(root, '.harness');
  fs.mkdirSync(state);
  const qa = createAcceptance({ projectStateDirectory: () => state, spawnStage });
  const configure = config => fs.writeFileSync(path.join(state, 'stages.json'), JSON.stringify(config));
  return { qa, root, configure };
}

test('registered unit commands need real passes, including for Node file-only TAP output', t => {
  const { qa, root, configure } = fixture(t, (route, cwd, stage, extra, options) => {
    assert.equal(stage, 'test');
    const env = { ...process.env, ...extra };
    delete env.NODE_TEST_CONTEXT;
    return spawnSync(process.execPath, route.args, { cwd, env, encoding: options.encoding });
  });
  const source = path.join(root, 'unit.mjs');
  fs.writeFileSync(source, '');
  assert.throws(() => qa.testProjectUnits(root, reports), /未报告非空通过结果/u);
  fs.writeFileSync(source, "import test from 'node:test'; test('works', () => {});");
  assert.deepEqual(qa.testProjectUnits(root, reports), { stage: 'test', results: [{ capability, passed: 1 }] });
  fs.writeFileSync(source, "import test from 'node:test'; test('fails', () => { throw Error('failure') });");
  assert.throws(() => qa.testProjectUnits(root, reports), { code: 'BIFANG_STAGE_CHECK_FAILED' });
  configure(defaultStageConfiguration([{ capability: 'other.adapter', unit }]));
  assert.throws(() => qa.testProjectUnits(root, reports), /缺少单元测试命令/u);
  configure(defaultStageConfiguration([{ capability, unit: { ...unit, cwd: '..' } }]));
  assert.throws(() => qa.testProjectUnits(root, reports), /项目内相对目录/u);
});

test('reporters count test cases, preserve host routing and clean transient Vitest reports', t => {
  const { qa, root } = fixture(t, (route, cwd, stage, env, options) => {
    assert.equal(options.projectRoot, root);
    if (route.command === 'go') {
      assert.equal(env.APP_ENV, 'test');
      return { status: 0, stdout: '{"Action":"pass"}\n{"Action":"pass","Test":"TestOne"}\n' };
    }
    if (route.command === 'cargo') return { status: 0, stdout: 'test result: ok. 2 passed\ntest result: ok. 1 passed\n' };
    const report = route.args.at(-1).split('=')[1];
    fs.writeFileSync(path.resolve(cwd, report), JSON.stringify({ success: true, numPassedTests: 4 }));
    return { status: 0 };
  });
  const cargo = { capability: 'cli.adapter', frameworkCore: '../framework/core/Cargo.toml',
    unit: { command: 'cargo', reporter: 'cargo', cwd: '.', args: ['test'], includeFrameworkCore: true } };
  const checks = [cargo,
    { capability: 'web.adapter', unit: { command: 'pnpm', reporter: 'vitest-json', args: ['test'], cwd: '.' } },
    { capability: 'go-server.adapter', unit: { command: 'go', reporter: 'go-json', args: ['test', '-json'], cwd: '.' } },
  ];
  assert.deepEqual(qa.testProjectUnits(root, checks).results.map(item => item.passed), [3, 3, 4, 1]);
  assert.deepEqual(fs.readdirSync(root), ['.harness']);
});

test('source E2E, artifact E2E and skipped checks have distinct results', t => {
  const calls = [];
  const { qa, root, configure } = fixture(t, (route, cwd, stage, env) => {
    calls.push([stage, JSON.parse(env.BIFANG_ARTIFACTS)]);
    return { status: 0 };
  });
  const config = defaultStageConfiguration(reports);
  const release = { channel: 'beta', gates: { e2e: { enabled: true }, semanticReview: { enabled: false } } };
  assert.throws(() => qa.releaseGateConfiguration(root, reports, release), /beta\.e2e/u);
  config.beta.e2e.push({ command: 'node', args: ['check.mjs'], cwd: '.' });
  configure(config);
  const routes = qa.releaseGateConfiguration(root, reports, release);
  assert.equal(qa.releaseGateResults(root, routes, release, {}).e2e.status, 'passed');
  qa.releaseGateResults(root, routes, release, {}, ['archive.zip']);
  release.gates.e2e.enabled = false;
  assert.equal(qa.releaseGateResults(root, routes, release, {}).e2e.status, 'skipped');
  assert.equal(qa.releaseGateResults(root, routes, {}, {}).e2e.status, 'unrecorded');
  assert.deepEqual(calls, [['beta', []], ['beta', ['archive.zip']]]);
});

test('review and baseline evidence must match the file and the reviewed source', t => {
  const { qa, root } = fixture(t);
  const file = path.join(root, 'proof.txt');
  fs.writeFileSync(file, 'proof');
  const proof = { file, sha256: digest('proof'), summary: 'checked' };
  const sourceHead = 'a'.repeat(40);
  const input = { e2e: { enabled: false }, semanticReview: { enabled: true, evidence: { ...proof, sourceHead } } };
  const gates = readReleaseGates(input);
  assert.throws(() => qa.releaseGateConfiguration(root, reports, { gates, sourceHead: 'b'.repeat(40) }), /未绑定/u);
  const routes = qa.releaseGateConfiguration(root, reports, { gates, sourceHead });
  assert.equal(qa.releaseGateResults(root, routes, { gates }, {}).semanticReview.status, 'recorded');
  const sourceSha256 = digest('source');
  const expected = { sourceSha256, plan: { steps: [{ id: capability, projectEntry: true }] } };
  const checks = ['tests', 'native'].map(kind => ({ capability, kind, ...proof }));
  assert.equal(evidenceFiles({ sourceSha256, checks }, expected).length, 2);
  assert.throws(() => evidenceFiles({ sourceSha256, checks: checks.slice(0, 1) }, expected), /缺少初始化证据/u);
  fs.writeFileSync(file, 'changed');
  assert.throws(() => readReleaseGates(input), /摘要不匹配/u);
  assert.throws(() => evidenceFiles({ sourceSha256, checks }, expected), /摘要不匹配/u);
});

test('update and migration checks use the actual rule text and require separate authorizations', t => {
  const { root } = fixture(t);
  const rule = { file: 'rules.md', line: 1, text: 'Verify the backup before rollout.' };
  fs.writeFileSync(path.join(root, rule.file), rule.text);
  const target = { project: 'example', environment: 'test', channel: 'preview', release: '1.0.0',
    distribution: 'internal', artifactSha256: digest('build') };
  const update = { target, operation: 'publish', checks: [{ id: 'backup', phase: 'verification', kind: 'automated-test',
    status: 'passed', reference: 'test-log', requirement: rule, summary: 'Backup verified' }] };
  assert.equal(inspectAppUpdate(root, update).gate.status, 'hold');
  const publicationAuthorization = { ...target, reference: 'publish-approval' };
  assert.equal(inspectAppUpdate(root, { ...update, publicationAuthorization }).gate.status, 'clear');
  const migration = { schemaVersion: 2, target: { instance: 'test/db', dialect: 'sqlite', version: '3', migration: 'v2' },
    rules: { backup: rule } };
  const { production } = inspectDatabaseMigration(root, migration);
  assert.equal(production.status, 'hold');
  assert.ok(production.blocking.some(item => item.condition === 'backup' && item.source.text === rule.text));
  assert.ok(production.blocking.some(item => item.condition === 'authorization'));
  fs.writeFileSync(path.join(root, rule.file), 'Updated policy');
  assert.throws(() => inspectAppUpdate(root, update), /规则出处无法核对/u);
  assert.throws(() => inspectDatabaseMigration(root, migration), /规则出处无法核对/u);
});
