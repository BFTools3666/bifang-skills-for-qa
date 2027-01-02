import { qualityCases } from '../.agents/skills/bifang-qa/scripts/quality-cases.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, combine } from '../.agents/skills/bifang-qa/scripts/evaluate.mjs'

const plan = (id='read', rest={}) => ({
  id, subject:id, environment:'windows', layer:'artifact',
  steps:'重新打开', expected:'从最终存储得到相同记录',
  kind:'assertions', rule:{ keys:['readback'] }, ...rest
})
const run = (cases=[plan()], rest={}) => ({
  schemaVersion:1, project:'one', batch:'r1', member:'desktop', target:'win-x64',
  channel:'release', artifactSha256:'1'.repeat(64), source:'live', mode:'release', cases, ...rest
})
const digest='a'.repeat(64)
const proof = (c=plan(),patch={},id=c.id+'-1') => ({
  attemptId:id, caseId:c.id, project:'one', batch:'r1', member:'desktop', target:'win-x64',
  channel:'release', runtimeSha256:'1'.repeat(64), planSha256:digest, subject:c.subject,
  environment:c.environment, layer:c.layer, proof:'raw', complete:true, exitCode:0,
  counts:{discovered:1,executed:1,skipped:0,failed:0}, facts:{readback:true}, ...patch
})
const decide=(r,receipts)=>evaluate(r,digest,receipts.map(receipt=>({
  caseId:receipt.caseId, attemptId:receipt.attemptId, receipt
})))
const single=(q)=>decide(run(),[proof(plan(),q)])
test('V01 校验成功、错误、零执行、全跳过和无断言',()=>{
  assert.equal(single({}).code,0)
  assert.equal(single({facts:{readback:false}}).code,1)
  assert.equal(single({exitCode:1}).code,2)
  for(const patch of [{counts:{discovered:0,executed:0,skipped:0,failed:0}},
    {counts:{discovered:1,executed:0,skipped:1,failed:0}},{facts:{}},{complete:false}]){
    assert.equal(single(patch).code,2)
  }
})
test('V02 运行其他实例不能填补未命中 ID',()=>{
  const result=decide(run([plan(),plan('lost')]),[proof()])
  assert.equal(result.code,2)
  assert.deepEqual(result.open,['lost'])
})
test('V03 十租户保留十次超时和四次复跑，倒序也不能补齐六个缺口',()=>{
  const cases=Array.from({length:10},(_,i)=>plan('T'+(i+1)))
  const receipts=[...cases.map(c=>proof(c,{complete:false})),...cases.slice(0,4).map(c=>proof(c,{},c.id+'-2'))]
  const report=decide(run(cases),receipts)
  assert.equal(report.attemptCount,14)
  assert.equal(report.code,2)
  assert.deepEqual(report.open.sort(),cases.slice(4).map(c=>c.id).sort())
  assert.deepEqual(decide(run(cases),receipts.reverse()),report)
  const wrong=proof(cases[0],{caseId:'T9'},'copy')
  assert.equal(decide(run(cases),[wrong]).open.length,10)
})
test('V04 同版本不同渠道、运行摘要和层级相互隔离',()=>{
  for(const patch of [{channel:'dev'},{runtimeSha256:'e'.repeat(64)},{layer:'source'},{member:'other'}])
    assert.equal(single(patch).code,2)
  assert.notEqual(decide(run(undefined,{channel:'dev'}),[proof(plan(),{channel:'dev'})]).code,0)
})
test('V05 父项本身通过仍须保留三个必测缺口，禁止循环',()=>{
  const cases=[plan(),...['child-1','child-2','child-3'].map(id=>plan(id,{parent:'read'}))]
  const r=decide(run(cases),[proof()])
  assert.equal(r.code,2)
  assert.deepEqual(r.groups.find(x=>x.id==='read').open,['child-1','child-2','child-3'])
  assert.throws(()=>decide(run([plan('loop',{parent:'loop'})]),[]))
})
test('V09 目标数据库与环境不能被回环或替代宿主覆盖',()=>{
  for(const environment of ['loopback','sqlite','fake']) assert.equal(single({environment}).code,2)
})
test('V12 缺步骤、缺预期、只见摘要、上轮凭证分别记录',()=>{
  for (const field of ['steps','expected']){
    const r=decide(run([plan('read',{[field]:''})]),[proof()])
    assert.equal(r.code,2);assert.ok(JSON.stringify(r).includes(field))
  }
  for (const bad of [{proof:'summary'},{batch:'old'},{planSha256:'0'.repeat(64)}]) assert.equal(single(bad).code,2)
})
test('V14 独立目标分别判定，无跨项目合并通过率',()=>{
  const a=single({}), b=decide(run(undefined,{project:'two'}),[])
  const all=combine([b,a])
  assert.equal(all.code,2); assert.equal(all.targets.length,2)
  assert.equal(all.targets.find(t=>t.project==='one').code,0)
  assert.equal(all.targets.find(t=>t.project==='two').code,2)
  assert.ok(!('passRate' in all));assert.throws(()=>combine([a,a]))
})
test('V18 顶层 passed-with-warning 不能覆盖子项实际失败',()=>{
  const p=plan('empty',{kind:'backup',rule:{mode:'empty'}})
  const r=decide(run([plan(),p]),[proof(),proof(p,{status:'passed-with-warning',facts:{
    initialCount:0,feedback:'success',fileWritten:true,queued:false,importRejected:true}})])
  assert.equal(r.code,1);assert.deepEqual(r.open,['empty'])
})
test('V21 旧成功和无断言不能覆盖有效失败；同批有失败与通过也不得自动放行',()=>{
  const fail=proof(plan(),{facts:{readback:false}},'bad')
  const r=decide(run(),[proof(plan(),{batch:'old'}),fail,proof(plan(),{},'rerun')])
  assert.equal(r.code,1);assert.equal(r.attemptCount,3)
  assert.equal(decide(run(),[proof(plan(),{proof:'summary'})]).code,2)
  assert.throws(()=>decide(run(),[proof(),proof()]))
})
test('缺少计划、重复 ID、无必测的计划不允许通过',()=>{
  for(const cases of [[],[plan(),plan()],[plan('optional',{required:false})]])
    assert.throws(()=>decide(run(cases),[]))
})
test('无效状态、回放计数、可疑时间和前序链不能在现场通过',()=>{
  assert.equal(single({status:'passed-maybe'}).code,2)
  assert.equal(single({countsOrigin:'offline-observation'}).code,2)
  assert.equal(single({previousAttemptId:'unknown'}).code,2)
  assert.equal(single({observedAt:'2026-02-31T01:02:03Z'}).code,2)
  const a=proof(plan(),{observedAt:'2026-01-01T00:00:01Z',complete:false},'a')
  const b=proof(plan(),{observedAt:'2026-01-01T00:00:02Z',previousAttemptId:'a'},'b')
  assert.equal(decide(run(),[b,a]).code,0)
  assert.equal(decide(run(),[a,{...b,observedAt:a.observedAt}]).code,2)
})
test('历史与合成不能建议发布，缺少已验主机或选测有疑问时暂缓',()=>{
  for(const source of ['fixture','replay'])assert.equal(decide(run(undefined,{source}),[proof()]).code,2)
  const c=plan('read',{layer:'source'})
  assert.equal(decide(run([c]),[proof(c)]).code,2)
  assert.equal(decide(run([plan(),plan('x',{required:false})]),[proof()]).code,2)
})
test('一次通过不能掩盖同批次证据丢失、错绑或执行器矛盾',()=>{
  const z={caseId:'read',attemptId:'x',error:'回执文件缺失'}
  const good={caseId:'read',attemptId:'y',receipt:proof(plan(),{},'y')}
  assert.equal(evaluate(run(),digest,[z,good]).code,2)
  for(const patch of [{batch:'old'},{status:'strange'},{status:'failed'}]){
    assert.equal(decide(run(),[proof(plan(),patch,'bad'),proof()]).code,2)
  }
})
test('V13 仅以数字记录实际峰值和时长，缺口可追溯',()=>{
  const c=plan('load',{kind:'capacity',rule:{minInFlight:8,minSeconds:600,maxP95Ms:120,maxErrorRate:0.01}})
  const x=decide(run([c]),[proof(c,{facts:{peakInFlight:1,seconds:60,comment:'confidential'}})])
  assert.equal(x.code,2)
  assert.match(x.results[0].reason,/1.*8.*60.*600/)
  assert.doesNotMatch(JSON.stringify(x),/confidential/)
})
test('有效业务失败不被非零退出码和通过的复测覆盖',()=>{
  const bad=proof(plan(),{status:'failed',exitCode:1,facts:{readback:false}},'bad')
  assert.equal(decide(run(),[bad,proof()]).code,1)
  assert.equal(single({exitCode:1}).code,2)
})
test('归档摘要相等也必须有效，回放代号不可用于现场',()=>{
  const c=plan('imp',{kind:'backup',rule:{mode:'import'}})
  const decideImport=(v,source='live')=>decide(run([c],{source,mode:'focus'}),[proof(c,{facts:{
    archiveHash:v,requestHash:v,accepted:true,before:['1'],pending:['1']}})]).code
  assert.equal(decideImport('N/A'),2)
  assert.equal(decideImport('H3'),2)
  assert.equal(decideImport('H3','replay'),0)
  assert.equal(decideImport('1'.repeat(64)),0)
})
test('独立对照出现冲突时，不能只选择数组比较的成功结果',()=>{
  const candidate='2'.repeat(64)
  for(const [mode,facts] of [
    ['import',{accepted:true,archiveHash:candidate,requestHash:candidate,before:['a'],pending:['a'],unchangedBeforeRestart:false}],
    ['export',{source:['a'],archive:['a'],archiveMatchesSource:false}],
    ['snapshot',{snapshot:['a'],changed:['a'],snapshotCount:2}],
    ['snapshot',{snapshot:['a'],changed:['a'],containsChanges:false}]
  ]){
    const c=plan('x',{kind:'backup',rule:{mode,allowDriverReadback:true}})
    assert.notEqual(decide(run([c]),[proof(c,{facts})]).code,0)
  }
})

test('T02 的 npm 替换验收分开判定行为、清理、安装与最终制品',()=>{
  const rows=qualityCases(['T02']).filter(c=>c.id.startsWith('T02.npm'))
  assert.deepEqual(rows.map(c=>[c.id,c.layer]),[
    ['T02.npmContract','unit'],['T02.npmCleanup','component'],
    ['T02.npmInstall','source'],['T02.npmArtifact','artifact']
  ])
  const receipts=rows.map(c=>proof(c,{facts:Object.fromEntries(c.rule.keys.map(key=>[key,true]))}))
  const batch=run(rows,{mode:'focus'})
  assert.equal(decide(batch,receipts).code,0)
  assert.deepEqual(decide(batch,receipts.slice(0,-1)).open,['T02.npmArtifact'])
  receipts[1].facts.noLateWrites=false
  assert.equal(decide(batch,receipts).code,1)
})

test('十二个主题的候选用例均能进入已有判定，逐条验证正例、反例和缺证',()=>{
  const topics=['T','D'].flatMap(prefix=>[1,2,3,4,5,6].map(n=>prefix+'0'+n))
  const rows=qualityCases(topics)
  assert.deepEqual([...new Set(rows.map(c=>c.subject))],topics)
  assert.equal(new Set(rows.map(c=>c.id)).size,rows.length)
  for(const c of rows){
    const verify=facts=>decide(run([c],{mode:'focus'}),[proof(c,{facts})]).code
    assert.equal(verify({}),2,c.id)
    if(c.kind==='contrast'){
      const facts={state:'hover',surface:'solid-srgb',background:'#ffffff',foreground:'#737373',textOpacity:1,overlays:[]}
      assert.equal(verify(facts),0)
      assert.equal(decide(run([c]),[proof(c,{facts})]).code,2)
      const hover={...facts,overlays:[{color:'#000000',opacity:0.04}]}
      assert.equal(verify(hover),1)
      assert.equal(verify({...hover,foreground:'#707070'}),0)
      assert.equal(verify({...facts,state:'default'}),2)
      assert.equal(verify({...facts,surface:'gradient'}),2)
      assert.equal(verify({...facts,overlays:[{color:'#000000',opacity:2}]}),2)
      assert.equal(verify({...facts,textOpacity:0.5}),1)
      continue
    }
    const good=Object.fromEntries(c.rule.keys.map(k=>[k,true]))
    assert.equal(verify(good),0,c.id)
    for(const key of c.rule.keys) assert.equal(verify({...good,[key]:false}),1,c.id+'.'+key)
  }
})
