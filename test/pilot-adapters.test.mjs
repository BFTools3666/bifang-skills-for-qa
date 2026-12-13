import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { aChecks, bChecks } from '../scripts/pilot-adapters.mjs'
import { observe } from '../.agents/skills/bifang-qa/scripts/observations.mjs'

const statuses = checks => checks.map(x => observe(x.kind, x.facts, x.rule).status)
const snapshot = (...ids) => ({ uiRows: ids.length, dbRows: ids.map(id => ({
  id: 'PRIVATE-' + id, org: 'PRIVATE-org', version: 1, permissions: ['PRIVATE-permission']
})) })
function roles(fixed = true) {
  return {
    candidate: { lane: fixed ? 'retryfix' : 'migration' },
    requests: [
      { status: 204, deliveredToBrowser: false, committedRowsBeforeAbort: 1, hasRequestId: fixed },
      { status: 204, deliveredToBrowser: true, hasRequestId: fixed }
    ],
    sameNonemptyRequestId: fixed, browserNetworkFailure: 'net::ERR_FAILED', businessEffect: 'success',
    snapshots: { before: snapshot(), afterLostReceipt: snapshot(1),
      afterRetry: fixed ? snapshot(1) : snapshot(1, 2),
      independentControlBefore: snapshot(), independentControlAfter: snapshot(2, 3), primaryFinal: snapshot(1) },
    changedPayloadConflict: 409, independentCreateStatuses: [204, 204], distinctRequestIdsForIndependentCreates: true
  }
}

test('A 同一表单重复落库失败，修复后重试、冲突、独立操作分别复核', () => {
  assert.deepEqual(statuses(aChecks(roles(false))), ['fail'])
  assert.deepEqual(statuses(aChecks(roles())), ['pass', 'pass', 'pass'])
  const early = roles()
  delete early.snapshots.primaryFinal
  delete early.snapshots.independentControlBefore
  delete early.snapshots.independentControlAfter
  delete early.independentCreateStatuses
  early.independentCreateStatus = 204
  early.distinctRequestIdForIndependentCreate = true
  early.snapshots.afterIndependentIntent = snapshot(1, 2)
  assert.deepEqual(statuses(aChecks(early)), ['pass', 'blocked', 'pass'])
})

test('A 缺少故障时点、请求标识或独立会话读回时不验收', () => {
  for (const change of [
    d => d.requests.reverse(), d => d.requests.pop(), d => { d.requests[0].committedRowsBeforeAbort = 0 },
    d => { d.requests[1].status = 500 }, d => { delete d.browserNetworkFailure },
    d => { d.sameNonemptyRequestId = false }, d => { delete d.snapshots.afterRetry.uiRows },
    d => { d.snapshots.afterLostReceipt.uiRows = 2 }, d => { d.snapshots.before = snapshot(8) }
  ]) {
    const doc = roles()
    change(doc)
    assert.equal(statuses(aChecks(doc))[0], 'blocked')
  }
})

test('A 总数相同但版本变更、请求未被拒绝、独立创建缺行均失败', () => {
  const doc = roles()
  doc.snapshots.afterRetry.dbRows[0].version++
  doc.changedPayloadConflict = 204
  doc.snapshots.independentControlAfter = snapshot(2)
  assert.deepEqual(statuses(aChecks(doc)), ['fail', 'fail', 'fail'])
  doc.snapshots.afterRetry = snapshot(1)
  doc.snapshots.primaryFinal.dbRows[0].permissions.push('PRIVATE-extra')
  doc.changedPayloadConflict = 409
  doc.snapshots.independentControlAfter = snapshot(1, 2)
  assert.deepEqual(statuses(aChecks(doc)), ['pass', 'fail', 'blocked'])
})

const digest = s => createHash('sha256').update(s).digest('hex')
const envelope = (history, promptLibrary) => ({
  format: 'bifang-super-mic-user-data', schemaVersion: 1, history, promptLibrary
})
function file(data) {
  const text = JSON.stringify(data)
  return { archiveSha256: digest(text), bytes: Buffer.byteLength(text) }
}
function roundTrip() {
  const data = envelope(null, null)
  const history = { version: 1, records: [{ snippet: 'PRIVATE-历史' }] }
  const prompts = { format: 'bifang-super-mic-local-prompts', schemaVersion: 1,
    entries: [{ prompt: { title: 'PRIVATE-title', body: 'PRIVATE-body' } }] }
  const archive = file(envelope(JSON.stringify(history), JSON.stringify(prompts)))
  const hashes = { historySha256: digest(JSON.stringify(history)), promptSha256: digest(JSON.stringify(prompts)) }
  return {
    empty: { status: 'passed', documentsInitiallyAbsent: true, data, ...file(data),
      exportMessage: 'Delivery data backed up · C:/PRIVATE-output',
      importMessage: 'There is no delivery history or prompt data to process.', requestScheduled: false },
    export: { history, prompts, ...hashes, ...archive },
    changedDocuments: { historySha256: digest('new-h'), promptSha256: digest('new-p'),
      historyCount: 2, receiverReadback: true, extraPrompt: 'PRIVATE-new' },
    import: { confirmControl: 'Replace and import', pending: true, requestSha256: archive.archiveSha256,
      previousDocumentsUnchanged: true },
    restore: { ...hashes, oldPid: 100, newPid: 200, historyCount: 1, promptNames: ['PRIVATE-title'],
      visibleProof: ['PRIVATE-title', 'PRIVATE-历史'], requestCleared: true, byteExact: true,
      automaticPriorSnapshotCount: 1, automaticPriorSnapshotSha256: digest('snapshot'),
      priorSnapshotContainsBothLaterChanges: true }
  }
}
const backup = trip => bChecks({ steps: { roundTrip: trip } })

test('B 空备份缺陷独立保留，后续四项成功不能抵消', () => {
  assert.deepEqual(statuses(backup(roundTrip())), ['fail', 'pass', 'pass', 'pass', 'pass'])
  const partial = { empty: { status: 'passed', documentsInitiallyAbsent: true } }
  assert.deepEqual(statuses(backup(partial)), Array(5).fill('blocked'))
})

test('B 重算档案内容与字节长度，识别换件、界面缺项、快照遗漏', () => {
  const trip = roundTrip()
  trip.export.bytes--
  trip.import.requestSha256 = digest('other')
  trip.restore.visibleProof.pop()
  trip.restore.priorSnapshotContainsBothLaterChanges = false
  assert.deepEqual(statuses(backup(trip)), Array(5).fill('fail'))
  const altered = roundTrip()
  altered.export.history.records[0].snippet += '!'
  assert.equal(statuses(backup(altered))[1], 'fail')
})

test('B 缺少本机断言、进程未更换或变更不足时保留证据缺口', () => {
  const trip = roundTrip()
  delete trip.import.previousDocumentsUnchanged
  trip.restore.oldPid = trip.restore.newPid
  delete trip.restore.automaticPriorSnapshotSha256
  assert.deepEqual(statuses(backup(trip)), ['fail', 'pass', 'blocked', 'blocked', 'blocked'])
  const unchanged = roundTrip()
  unchanged.changedDocuments.historySha256 = unchanged.export.historySha256
  assert.deepEqual(statuses(backup(unchanged)), ['fail', 'pass', 'blocked', 'blocked', 'blocked'])
})

test('转换不改原件，代号仅本次有效，输出不含路径、业务内容或原摘要', () => {
  for (const [convert, input] of [[aChecks, roles()], [backup, roundTrip()]]) {
    const original = structuredClone(input)
    const checks = convert(input)
    assert.deepEqual(input, original)
    assert.deepEqual(convert(input), checks)
    assert.doesNotMatch(JSON.stringify(checks), /PRIVATE|[a-f0-9]{64}|C:\//)
  }
  assert.deepEqual(statuses(aChecks(null)), ['blocked'])
  assert.deepEqual(statuses(bChecks(null)), Array(5).fill('blocked'))
})
