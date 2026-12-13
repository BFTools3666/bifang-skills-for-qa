// Read-only adapters for the two pilot receipts. Never echo runner messages, values,
// paths or digests. Aliases preserve equality inside one receipt and reset on every call.
import { createHash } from 'node:crypto'

const nonempty = x => typeof x === 'string' && x.trim().length > 0
const count = x => Number.isSafeInteger(x) && x >= 0
const positive = x => count(x) && x > 0
const boolean = x => typeof x === 'boolean' ? x : undefined
const validHash = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)
const digest = s => createHash('sha256').update(s).digest('hex')
const sameValues = (a, b) => a.length === b.length && b.every(nonempty)
  && JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())
function aliases(prefix) {
  const seen = new Map()
  return value => {
    if (!seen.has(value)) seen.set(value, prefix + (seen.size + 1))
    return seen.get(value)
  }
}
function check(id, kind, rule, observed, steps, expected) {
  const facts = Object.fromEntries(Object.entries(observed).filter(([,v]) => v !== undefined))
  return { id, kind, rule, facts, steps, expected }
}

export function aChecks(doc) {
  const alias = aliases('R')
  const s = doc?.snapshots ?? {}
  const lane = doc?.candidate?.lane
  const [first, second] = Array.isArray(doc?.requests) && doc.requests.length === 2 ? doc.requests : []
  function rows(snapshot) {
    const list = snapshot?.dbRows
    if (!Array.isArray(list) || !list.every(r => nonempty(r?.id) && nonempty(r.org) && positive(r.version)
      && Array.isArray(r.permissions) && r.permissions.length && r.permissions.every(nonempty))
      || new Set(list.map(r => r.id)).size !== list.length) return
    return list.map(r => alias(JSON.stringify([r.org, r.id, r.version, [...r.permissions].sort()])))
  }
  function window(from, to) {
    return { before: from?.uiRows === from?.dbRows?.length ? rows(from) : undefined,
      after: rows(to), uiCount: count(to?.uiRows) ? to.uiRows : undefined }
  }
  const retry = window(s.afterLostReceipt, s.afterRetry)
  const sameKey = first?.hasRequestId === true && second?.hasRequestId === true && doc?.sameNonemptyRequestId === true
  // The legacy driver resubmits the open form, without a request key. Only use
  // that weaker evidence to expose a duplicate, never to certify a successful fix.
  const legacyDuplicate = lane === 'migration' && first?.hasRequestId === false && second?.hasRequestId === false
    && doc?.sameNonemptyRequestId === false && retry.after?.length === 2 && retry.after.includes(retry.before?.[0])
    && s.afterRetry.dbRows.every(r => r.org === s.afterLostReceipt.dbRows[0].org
      && sameValues(r.permissions, s.afterLostReceipt.dbRows[0].permissions))
  const results = [check('ROLE-NET', 'write', { mode: 'retry' }, {
    ...retry, sameIntent: (lane === 'retryfix' && sameKey) || legacyDuplicate,
    sameRequestId: boolean(doc?.sameNonemptyRequestId),
    committedBeforeDrop: s.before?.uiRows === 0 && rows(s.before)?.length === 0 && first?.status === 204
      && first.committedRowsBeforeAbort === 1 && retry.before?.length === 1,
    responseLost: first?.deliveredToBrowser === false && doc?.browserNetworkFailure === 'net::ERR_FAILED',
    retried: second?.status === 204 && second.deliveredToBrowser === true
  }, '提交角色，确认落库后中断回执，重试同一表单，再从独立会话和数据库读回。',
  '只保留首次提交的角色，版本、权限与界面数量一致。')]
  if (lane !== 'retryfix') return results

  // Only the second driver revision recorded a separate post-conflict snapshot.
  const code = doc.changedPayloadConflict
  const conflict = Number.isInteger(code) && code >= 200 && code <= 599
  results.push(check('ROLE-CONFLICT', 'write', { mode: 'conflict' }, {
    ...window(s.afterRetry, s.primaryFinal), sameIntent: sameKey,
    changedPayload: conflict, rejected: conflict ? code === 409 : undefined
  }, '复用请求标识并变更提交内容，再次核对原角色。', '返回冲突，原记录及界面读回不变。'))

  const pair = doc.independentCreateStatuses !== undefined || s.independentControlBefore !== undefined
    || s.independentControlAfter !== undefined
  const controls = pair ? window(s.independentControlBefore, s.independentControlAfter)
    : window(s.afterRetry, s.afterIndependentIntent)
  const statuses = doc.independentCreateStatuses
  results.push(check('ROLE-INDEPENDENT', 'write', { mode: 'independent', count: pair ? 2 : 1 }, {
    ...controls, newIntent: pair
      ? doc.distinctRequestIdsForIndependentCreates === true && Array.isArray(statuses)
        && statuses.length === 2 && statuses.every(x => x === 204) && controls.before?.length === 0
        && controls.after?.every(x => !retry.after?.includes(x)) === true
      : doc.distinctRequestIdForIndependentCreate === true && doc.independentCreateStatus === 204
        && controls.before?.length === 1
  }, pair ? '用不同请求标识独立创建两次同名角色并读回。' : '用新请求标识另建同名角色并读回。',
  '每次独立创建均各新增一条记录，原记录保留。'))
  return results
}

const format = 'bifang-super-mic-user-data'
const emptyMessage = 'There is no delivery history or prompt data to process.'
function emptyBackup(e) {
  const data = e?.data
  const isEmpty = data?.format === format && data.schemaVersion === 1 && data.history === null
    && data.promptLibrary === null
  const payload = isEmpty && JSON.stringify(data)
  const written = isEmpty && digest(payload) === e.archiveSha256 && Buffer.byteLength(payload) === e.bytes
  return {
    initialCount: e?.documentsInitiallyAbsent === true ? 0 : undefined,
    feedback: typeof e?.exportMessage === 'string' && e.exportMessage.startsWith('Delivery data backed up · ')
      ? 'success' : e?.exportMessage === emptyMessage ? 'empty' : undefined,
    fileWritten: written ? true : (e?.fileWritten === false && !data && !e.archiveSha256 && !e.bytes ? false : undefined),
    queued: boolean(e?.requestScheduled), importRejected: e?.importMessage === emptyMessage ? true : undefined
  }
}

export function bChecks(doc) {
  const { empty, export: ex, changedDocuments: c, import: imp, restore: r } = doc?.steps?.roundTrip ?? {}
  const alias = aliases('H')
  const hash = h => validHash(h) ? alias(h) : undefined
  const pair = x => validHash(x?.historySha256) && validHash(x.promptSha256)
    ? [hash(x.historySha256), hash(x.promptSha256)] : undefined
  const source = pair(ex)
  const archiveHash = hash(ex?.archiveSha256)
  const records = ex?.history?.records
  const entries = ex?.prompts?.entries
  const complete = ex?.history?.version === 1 && Array.isArray(records) && records.length
    && records.every(x => nonempty(x?.snippet)) && ex?.prompts?.format === 'bifang-super-mic-local-prompts'
    && ex.prompts.schemaVersion === 1 && Array.isArray(entries) && entries.length
    && entries.every(x => nonempty(x?.prompt?.title) && nonempty(x.prompt.body))
  let archive, envelopeMatches, visibleMatches
  if (complete) {
    // The v4 envelope stores each document as a compact JSON string, not an object.
    const history = JSON.stringify(ex.history), promptLibrary = JSON.stringify(ex.prompts)
    const encoded = JSON.stringify({ format, schemaVersion: 1, history, promptLibrary })
    archive = [hash(digest(history)), hash(digest(promptLibrary))]
    if (archiveHash && positive(ex.bytes))
      envelopeMatches = digest(encoded) === ex.archiveSha256 && Buffer.byteLength(encoded) === ex.bytes
    if (Array.isArray(r?.promptNames) && Array.isArray(r.visibleProof) && count(r.historyCount)) {
      const titles = entries.map(x => x.prompt.title)
      visibleMatches = records.length === r.historyCount && sameValues(titles, r.promptNames)
        && sameValues([...titles, ...records.map(x => x.snippet)], r.visibleProof)
    }
  }
  const changed = pair(c)
  const verifiedChange = complete && changed && source && changed.every((h, i) => h !== source[i])
    && c.receiverReadback === true && c.historyCount === records.length + 1 && nonempty(c.extraPrompt)
    && entries.every(x => x.prompt.title !== c.extraPrompt)
  return [
    check('DATA-EMPTY', 'backup', { mode: 'empty' }, emptyBackup(empty),
      '从空资料开始备份，如有文件则尝试导入并检查恢复队列。', '提示无资料，不生成文件，不安排恢复。'),
    check('DATA-EXPORT', 'backup', { mode: 'export', requireEnvelope: true }, {
      source, archive, archiveHash, envelopeMatches
    }, '导出历史和提示词，按原格式重算两份文档及归档的摘要与长度。', '两份文档摘要、归档摘要与字节数均一致。'),
    check('DATA-IMPORT', 'backup', { mode: 'import', allowDriverReadback: true }, {
      archiveHash, requestHash: hash(imp?.requestSha256),
      accepted: imp?.confirmControl === 'Replace and import' ? boolean(imp.pending) : undefined,
      unchangedBeforeRestart: verifiedChange ? boolean(imp?.previousDocumentsUnchanged) : undefined
    }, '新增历史和提示词后选择替换导入，对比待恢复文件并核对重启前状态。', '待恢复文件与导出件相同，本机检查确认当前资料未提前被替换。'),
    check('DATA-RESTORE', 'backup', { mode: 'restore', requireSnapshot: false, requireVisible: true, requireByteExact: true }, {
      exported: source, changed: verifiedChange ? changed : undefined, restored: pair(r),
      restarted: positive(r?.oldPid) && positive(r.newPid) ? r.oldPid !== r.newPid : undefined,
      requestCleared: boolean(r?.requestCleared), byteExact: boolean(r?.byteExact), visibleMatches
    }, '核对重启前后进程，读回两份文档、界面内容及恢复请求。', '恢复资料与原导出一致，界面可见且待恢复请求已清除。'),
    check('DATA-SNAPSHOT', 'backup', { mode: 'snapshot', allowDriverReadback: true }, {
      snapshotCount: count(r?.automaticPriorSnapshotCount) ? r.automaticPriorSnapshotCount : undefined,
      snapshotHash: hash(r?.automaticPriorSnapshotSha256),
      containsChanges: verifiedChange ? boolean(r?.priorSnapshotContainsBothLaterChanges) : undefined
    }, '核对自动快照数量、摘要和本机对新增资料的检查结果。', '本机确认唯一快照包含导出后新增的两类资料。')
  ]
}
