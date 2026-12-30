import test from 'node:test';
import assert from 'node:assert/strict';
import { observe } from '../.agents/skills/bifang-qa/scripts/observations.mjs';

// Synthetic examples only. Strings stand for stable record fingerprints or ordered document digests.
function check(kind, rule, facts, expected) {
  const { status, reason } = observe(kind, facts, rule);
  assert.equal(status, expected, reason);
  assert.match(reason, /[\u4e00-\u9fff]/);
}

const retry = {
  before: ['a:v1'], after: ['a:v1'], uiCount: 1,
  committedBeforeDrop: true, responseLost: true, retried: true, sameIntent: true,
};
const added = { before: ['a:v1'], after: ['b:v1', 'a:v1'], uiCount: 2, newIntent: true };
const restored = {
  exported: ['doc-a', 'doc-b'], changed: ['doc-a-v2', 'doc-b-v2'], restored: ['doc-a', 'doc-b'],
  snapshot: ['doc-a-v2', 'doc-b-v2'], restarted: true, requestCleared: true,
};

test('V06 the retry is checked against the committed record and independent readback', () => {
  const rule = { mode: 'retry' };
  check('write', rule, retry, 'pass');
  check('write', rule, { ...retry, ...added, status: 'passed' }, 'fail');
  check('write', rule, { ...retry, after: ['a:v2'] }, 'fail');
  check('write', rule, { ...retry, ...added, before: added.after }, 'fail');
  check('write', rule, { ...retry, before: [], after: [], uiCount: 0 }, 'blocked');
  check('write', rule, { ...retry, responseLost: false }, 'blocked');
  check('write', rule, { ...retry, uiCount: undefined }, 'blocked');
  check('write', rule, { ...retry, sameIntent: 'true' }, 'blocked');
});

test('V06 a rejected change must leave the original content intact', () => {
  const rule = { mode: 'conflict' };
  const facts = { before: ['a:v1'], after: ['a:v1'], uiCount: 1,
    sameIntent: true, changedPayload: true, rejected: true };
  check('write', rule, facts, 'pass');
  check('write', rule, { ...facts, rejected: false }, 'fail');
  check('write', rule, { ...facts, after: ['a:v2'] }, 'fail');
  check('write', rule, { ...facts, changedPayload: false }, 'blocked');
});

test('V15 and V16 a new intent is independent of the prior retry', () => {
  check('write', { mode: 'retry' }, retry, 'pass');
  const rule = { mode: 'independent' };
  check('write', rule, added, 'pass');
  check('write', rule, { ...added, after: added.before, uiCount: 1 }, 'fail');
  check('write', rule, { ...added, after: ['b:v1', 'a:v2'] }, 'fail');
  check('write', rule, { ...added, newIntent: false }, 'blocked');
  check('write', { ...rule, count: 2 }, { ...added, before: [] }, 'pass');
  check('write', { ...rule, count: 2 }, { ...added, before: [], after: ['a', 'a'] }, 'blocked');
});

test('V17 a stop and persistent row alone cannot establish restart deduplication', () => {
  const rule = { mode: 'restartRetry' };
  check('write', rule, retry, 'blocked');
  check('write', rule, { ...retry, restartedBeforeRetry: true, retried: false }, 'blocked');
  check('write', rule, { ...retry, restartedBeforeRetry: true }, 'pass');
  check('write', rule, { ...retry, ...added, restartedBeforeRetry: true }, 'fail');
});

test('V07 and V18 distinguish the export, import and restore, ignoring aggregate status', () => {
  const status = 'passed-with-warning';
  const exp = { source: ['doc-a', 'doc-b'], archive: ['doc-a', 'doc-b'], status };
  const imp = { accepted: true, archiveHash: 'a', requestHash: 'a',
    before: ['doc-a-v2', 'doc-b-v2'], pending: ['doc-a-v2', 'doc-b-v2'], status };
  check('backup', { mode: 'export' }, exp, 'pass');
  check('backup', { mode: 'export' }, { ...exp, archive: ['doc-a'] }, 'fail');
  check('backup', { mode: 'export' }, { dialogBlocked: true, status }, 'blocked');
  check('backup', { mode: 'import' }, imp, 'pass');
  check('backup', { mode: 'import' }, { ...imp, requestHash: 'b' }, 'fail');
  check('backup', { mode: 'import' }, { ...imp, pending: ['doc-a', 'doc-b'] }, 'fail');
  check('backup', { mode: 'import' }, { accepted: false, archiveHash: 'a' }, 'fail');
  check('backup', { mode: 'import' }, { status }, 'blocked');
  check('backup', { mode: 'restore' }, { ...restored, status }, 'pass');
  check('backup', { mode: 'restore' }, { ...restored, snapshot: restored.exported }, 'fail');
  check('backup', { mode: 'restore' }, { ...restored, restored: restored.changed }, 'fail');
  check('backup', { mode: 'restore' }, { ...restored, requestCleared: false }, 'fail');
  check('backup', { mode: 'restore' }, { ...restored, changed: restored.exported }, 'blocked');
  check('backup', { mode: 'restore' }, { ...restored, restarted: false }, 'blocked');
});

test('V18 and V19 empty input needs a clear refusal and absence of side effects', () => {
  const rule = { mode: 'empty' };
  const facts = { initialCount: 0, feedback: 'empty', fileWritten: false, queued: false };
  check('backup', rule, { ...facts, status: 'passed',
    feedback: 'success', fileWritten: true, importRejected: true }, 'fail');
  check('backup', rule, facts, 'pass');
  check('backup', rule, { ...facts, queued: true }, 'fail');
  check('backup', rule, { ...facts, feedback: 'timeout' }, 'blocked');
  check('backup', rule, { ...facts, fileWritten: undefined }, 'blocked');
});

test('V18 reduced native evidence requires explicit permission for each step', () => {
  const local = { allowDriverReadback: true };
  for (const [mode, facts] of [
    ['export', { source: ['doc-a', 'doc-b'], archiveHash: 'a', bytes: 1024, archiveMatchesSource: true }],
    ['import', { archiveHash: 'a', requestHash: 'a', accepted: true, unchangedBeforeRestart: true }],
    ['snapshot', { snapshotCount: 1, snapshotHash: 's', containsChanges: true }],
  ]) {
    check('backup', { mode }, facts, 'blocked');
    check('backup', { mode, ...local }, facts, 'pass');
    check('backup', { mode, ...local }, { status: 'passed' }, 'blocked');
  }
  check('backup', { mode: 'snapshot', ...local },
    { snapshotCount: 1, snapshotHash: 's', containsChanges: false }, 'fail');
  check('backup', { mode: 'snapshot' }, { snapshot: ['doc-a-v2', 'doc-b-v2'], changed: ['doc-a-v2', 'doc-b-v2'] }, 'pass');
  const facts = { ...restored, snapshot: undefined };
  check('backup', { mode: 'restore' }, facts, 'blocked');
  check('backup', { mode: 'restore', requireSnapshot: false }, facts, 'pass');
});

test('V18 extra observations cannot be ignored, and planned checks cannot disappear', () => {
  for (const [mode, facts, field, requirement] of [
    ['export', { source: ['a'], archive: ['a'] }, 'envelopeMatches', 'requireEnvelope'],
    ['restore', restored, 'byteExact', 'requireByteExact'],
    ['restore', restored, 'visibleMatches', 'requireVisible'],
  ]) {
    check('backup', { mode }, { ...facts, [field]: false }, 'fail');
    check('backup', { mode }, { ...facts, [field]: 'true' }, 'blocked');
    const rule = { mode, [requirement]: true };
    check('backup', rule, facts, 'blocked');
    check('backup', rule, { ...facts, [field]: true }, 'pass');
  }
});

test('V08 and V20 actual text, enablement and interaction are independent checks', () => {
  const ui = { visible: true, locale: 'zh-CN', enabled: false, text: '可提交' };
  const label = { locale: 'zh-CN', text: '已结束' };
  check('ui', { enabled: false }, ui, 'pass');
  check('ui', label, ui, 'fail');
  check('ui', label, { ...ui, text: 'dialog.closed' }, 'fail');
  check('ui', label, { ...ui, text: '已结束' }, 'pass');
  check('ui', label, { ...ui, locale: 'en' }, 'blocked');
  check('ui', label, { ...label, dictionaryKey: 'closed' }, 'blocked');
  check('ui', { expanded: true }, { visible: true, expanded: false }, 'blocked');
  check('ui', { expanded: true }, { visible: true, attempted: true, expanded: false }, 'fail');
  check('ui', { expanded: true }, { visible: true, attempted: true, expanded: true }, 'pass');
});

test('V09 and V10 the required fault point and target must be observed', () => {
  const rule = { stage: 'mid-write', target: 'native' };
  const facts = { stage: 'mid-write', target: 'native', before: ['a'], after: ['a'] };
  check('fault', rule, facts, 'pass');
  check('fault', rule, { ...facts, target: 'simulated' }, 'blocked');
  check('fault', rule, { ...facts, stage: 'pre-write' }, 'blocked');
  check('fault', rule, { ...facts, after: ['b'] }, 'fail');
});

test('V13 requested concurrency is not observed concurrency, thresholds come from plan', () => {
  const rule = { minInFlight: 8, minSeconds: 600, maxP95Ms: 200, maxErrorRate: 0.01 };
  const facts = { peakInFlight: 8, seconds: 600, p95Ms: 200, requests: 1000, errors: 10 };
  check('capacity', rule, facts, 'pass');
  check('capacity', rule, { ...facts, requested: 8, peakInFlight: 1, seconds: 60 }, 'blocked');
  check('capacity', rule, { ...facts, seconds: 60 }, 'blocked');
  check('capacity', rule, { ...facts, requests: 0 }, 'blocked');
  check('capacity', rule, { ...facts, p95Ms: 201 }, 'fail');
  check('capacity', rule, { ...facts, errors: 11 }, 'fail');
  check('capacity', {}, facts, 'blocked');
});

test('no positive verdict from unknown kinds, empty plans or status fields alone', () => {
  for (const kind of ['write', 'backup', 'ui', 'fault', 'capacity', 'unknown', 'constructor']) {
    check(kind, {}, { status: 'passed' }, 'blocked');
    check(kind, null, null, 'blocked');
  }
});
