import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { discover, preflight } from '../.agents/skills/bifang-qa/scripts/discover.mjs';

function fixture(t) {
  const temp = path.resolve(tmpdir());
  const root = mkdtempSync(path.join(temp, 'bifang-qa-discovery-'));
  t.after(() => {
    assert.equal(path.dirname(root), temp);
    assert.match(path.basename(root), /^bifang-qa-discovery-/u);
    rmSync(root, { recursive: true, force: true });
  });
  const put = (relative, data) => {
    const file = path.join(root, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(data));
  };
  return { root, put };
}

const route = { command: 'node', args: ['private-argument'], cwd: '.' };

test('已登记 CLI 时仅提示额外宿主线索，不加载其走查项或泄露原始字段', t => {
  const { root, put } = fixture(t);
  put('workspace.json', { projects: [
    { id: 'mix', directory: 'app', technologies: ['NSH', 'Rust'], targetPlatforms: ['windows', 'macos'] },
  ] });
  put('app/.harness/bifang/capabilities.json', { selected: ['cli.adapter'] });
  put('app/.harness/bifang/inventory.json', { active: ['cli.package', 'rust.core'], token: 'private-field' });
  put('app/.harness/stages.json', { test: { unit: [route, route], e2e: [] }, beta: { e2e: [] }, release: { e2e: [] } });
  writeFileSync(path.join(root, 'app/package.json'), 'irrelevant malformed manifest');
  const result = discover(root);
  const [member] = result.projects;
  assert.equal(result.mode, 'release');
  assert.deepEqual(member.targets, ['cli']);
  assert.deepEqual(member.inferredTargets, ['nsh']);
  assert.deepEqual(member.platforms, ['windows', 'macos']);
  assert.deepEqual(member.capabilities, ['cli.adapter', 'cli.package', 'rust.core']);
  assert.deepEqual(member.stages, { unit: 2, e2e: { test: 0, beta: 0, release: 0 } });
  assert.match(result.warnings[0], /E2E 未登记.*test、beta、release/u);
  assert.match(member.checks.join(' '), /Rust CLI/u);
  assert.doesNotMatch(member.checks.join(' '), /NSH|跨端|窄窗/u);
  assert.doesNotMatch(JSON.stringify(result), /private-|bifang-qa-discovery-|租户/u);
});

test('集中状态与成员独立状态按成员读取，筛选不访问其他成员目录', t => {
  const { root, put } = fixture(t);
  const state = '.harness/projects/site';
  put('workspace.json', { repository: 'monorepo', projects: [
    { id: 'site', directory: 'web', stateDirectory: state },
    { id: 'api', directory: 'server' },
  ] });
  put('web/package.json', {});
  put(state + '/bifang/capabilities.json', { selected: ['react-web.adapter', 'react.auth-session'] });
  writeFileSync(path.join(root, state, 'rust-adapters.json'), 'irrelevant malformed bindings');
  put(state + '/stages.json', { test: { e2e: [route] }, beta: { e2e: [{}] }, release: { e2e: [route, route] } });
  const [site] = discover(root, { projects: ['site'] }).projects;
  assert.deepEqual(site.targets, ['react-web']);
  assert.deepEqual(site.stages.e2e, { test: 1, beta: 0, release: 2 });
  assert.match(site.warnings[0], /E2E 未登记.*beta/u);
  assert.match(site.checks.join(' '), /回执/u);
  put('server/.harness/bifang/capabilities.json', { selected: ['rust-server.adapter', 'rust-server.persistence'] });
  const [, server] = discover(root).projects;
  assert.deepEqual(server.targets, ['rust-server']);
  assert.match(server.checks.join(' '), /真实迁移/u);
  assert.doesNotMatch(server.checks.join(' '), /鼠标|窄窗/u);
  assert.throws(() => discover(root, { projects: ['absent'] }), /不存在/u);
  put('web/.harness/stages.json', {});
  assert.throws(() => discover(root), /集中状态/u);
});

test('独立项目读取创建记录和 Rust 绑定，五种模式给出不同范围', t => {
  const { root, put } = fixture(t);
  put('.harness/creation.json', { project: { projectId: 'bridge' } });
  put('.harness/rust-adapters.json', { adapters: { 'mcp.adapter': { targetPlatforms: ['linux'] } } });
  const firstChecks = new Set();
  for (const mode of ['quick', 'focus', 'full', 'release', 'inspect']) {
    const [p] = discover(root, { mode, projects: ['bridge'] }).projects;
    assert.deepEqual(p.targets, ['mcp']);
    assert.deepEqual(p.platforms, ['linux']);
    firstChecks.add(p.checks[0]);
    assert.match(p.checks.join(' '), /实际目标客户端/u);
  }
  assert.equal(firstChecks.size, 5);
  assert.throws(() => discover(root, { mode: 'publish' }), /模式/u);
});

test('旧宿主不生成验收目标，也不把内嵌页面当成独立网站', t => {
  const { root, put } = fixture(t);
  put('.harness/bifang/capabilities.json', { selected: ['go-server.adapter', 'tauri.adapter'] });
  put('package.json', { dependencies: { react: '19', vite: '8' } });
  assert.deepEqual(discover(root).projects[0].targets, []);
  put('.harness/bifang/capabilities.json', { selected: [] });
  for (const field of ['devDependencies', 'optionalDependencies', 'peerDependencies']) {
    put('package.json', { dependencies: { react: '19', vite: '8' }, [field]: { '@tauri-apps/api': '2' } });
    assert.deepEqual(discover(root).projects[0].targets, []);
  }
  put('package.json', { dependencies: { react: '19', vite: '8' } });
  assert.deepEqual(discover(root).projects[0].targets, ['react-web']);
  put('src-tauri/tauri.conf.json', {});
  assert.deepEqual(discover(root).projects[0].targets, []);
});

test('按已登记的端能力分流，React 共用层不额外推断浏览器网站', t => {
  const { root, put } = fixture(t);
  const expected = {
    'react-web': /Edge/u, 'plasmo-extension': /Chrome MV3/u, nsh: /NSH/u,
    'rust-server': /Rust 服务/u, cli: /退出码/u, mcp: /协议输出/u,
  };
  for (const [target, risk] of Object.entries(expected)) {
    put('.harness/bifang/capabilities.json', { selected: [target + '.adapter', 'react.foundation'] });
    const [project] = discover(root).projects;
    assert.deepEqual(project.targets, [target]);
    assert.match(project.checks.join(' '), risk);
  }
});

test('工作区拒绝路径越界、符号链接和重复成员，不复制 JSON 中的敏感内容', t => {
  const { root, put } = fixture(t);
  const member = { id: 'safe', directory: 'safe' };
  for (const directory of ['../unsafe', '..\\unsafe', '/unsafe', 'C:\\unsafe', 'bad/../bad']) {
    put('workspace.json', { projects: [{ ...member, directory }] });
    assert.throws(() => discover(root), /工作区内/u);
  }
  put('workspace.json', { projects: [member, member] });
  assert.throws(() => discover(root), /重复/u);
  put('workspace.json', { projects: [{ ...member, stateDirectory: '../other' }] });
  put('safe/package.json', {});
  assert.throws(() => discover(root), /stateDirectory/u);
  put('workspace.json', { projects: [member] });
  symlinkSync(root, path.join(root, 'safe/.harness'), 'junction');
  assert.throws(() => discover(root), /链接/u);
  writeFileSync(path.join(root, 'workspace.json'), 'private invalid json');
  assert.throws(() => discover(root), e => /JSON/u.test(e.message) && !e.message.includes('private'));
});

test('V11 缓存盘不足或用户进程归属不明只阻断相关动作，独立检查继续', () => {
  const disk = { id: 'cache', freeBytes: 10, requiredBytes: 6, writable: true };
  const actions = [
    { id: 'build', disks: [{ ...disk, id: 'output' }, { ...disk, requiredBytes: 11 }] },
    { id: 'shared', disks: [disk, disk] },
    { id: 'upgrade', processes: [{ ownedByRun: false, name: 'private-process' }] },
    { id: 'review' },
    { id: 'sandbox', disks: [disk], processes: [{ ownedByRun: true }] },
  ];
  const before = structuredClone(actions);
  const result = preflight(actions);
  assert.deepEqual(result.ready, ['review', 'sandbox']);
  assert.deepEqual(result.blocked.map(item => item.id), ['build', 'shared', 'upgrade']);
  assert.match(result.blocked[0].reasons[0], /cache.*预算/u);
  assert.match(result.blocked[2].reasons[0], /归属/u);
  assert.doesNotMatch(JSON.stringify(result), /private-process/u);
  assert.deepEqual(actions, before);
});

test('V11 未知容量、缺少可写证据或进程归属不可视为就绪', () => {
  const result = preflight([
    { id: 'a', disks: [{ id: 'temp', writable: true, requiredBytes: 1 }] },
    { id: 'b', disks: [{ id: 'work', requiredBytes: 0, freeBytes: 0 }] },
    { id: 'c', processes: [{}] },
  ]);
  assert.deepEqual(result.ready, []);
  assert.equal(result.blocked.length, 3);
  assert.throws(() => preflight([{ id: 'a' }, { id: 'a' }]), /唯一/u);
});
