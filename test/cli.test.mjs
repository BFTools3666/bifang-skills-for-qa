import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync,symlinkSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

const qa=fileURLToPath(new URL('../scripts/qa.mjs',import.meta.url))
const cli=(...args)=>spawnSync(process.execPath,[qa,...args],{encoding:'utf8'})
const save=(file,data)=>{
  const bytes=JSON.stringify(data)+'\n'
  writeFileSync(file,bytes)
  return createHash('sha256').update(bytes).digest('hex')
}
function example(t){
  const root=mkdtempSync(join(tmpdir(),'qa-cli-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const input=join(root,'input'), out=join(root,'output')
  mkdirSync(join(input,'receipts'),{recursive:true})
  const shared={project:'a',batch:'one',member:'web',channel:'release',target:'edge'}
  const scope={environment:'windows',layer:'host',subject:'T1'}
  const plan={schemaVersion:1,...shared,mode:'release',source:'live',artifactSha256:'1'.repeat(64),
    cases:[{id:'add',...scope,steps:'点击',expected:'可读',kind:'assertions',rule:{keys:['stored']}}]}
  const receipt={...shared,...scope,caseId:'add',attemptId:'attempt1',runtimeSha256:plan.artifactSha256,
    planSha256:save(join(input,'plan.json'),plan),complete:true,proof:'raw',exitCode:0,
    counts:{executed:1,failed:0,skipped:0,discovered:1},facts:{stored:true,secret:'NeverPrintThisValue'}}
  const index=join(input,'attempts.jsonl'),file='receipts/1.json'
  const row={caseId:'add',attemptId:'attempt1',file,sha256:save(join(input,file),receipt)}
  save(index,row)
  return {root,input,out,index,row,receipt,run:()=>cli('evaluate','--input',input,'--out',out),
    report:()=>JSON.parse(readFileSync(join(out,'decision.json'),'utf8'))}
}
test('CLI 独立报告不泄露观察值，不覆盖旧结果，不写入输入目录', t=>{
  const x=example(t)
  assert.equal(x.run().status,0)
  const result=x.report()
  assert.equal(result.targets[0].results[0].attempts[0].sha256,x.row.sha256)
  for(const file of ['decision.json','decision.md','return.md']){
    const report=readFileSync(join(x.out,file),'utf8')
    assert.doesNotMatch(report,/NeverPrintThisValue/)
    assert.match(report,/add/)
  }
  assert.equal(x.run().status,3)
  assert.deepEqual(x.report(),result)
  assert.equal(cli('evaluate','--input',x.input,'--out',join(x.input,'new')).status,3)
})
test('CLI V21 文件篡改和只有索引均受阻，并保留证据号',t=>{
  const x=example(t)
  save(x.index,{...x.row,sha256:'0'.repeat(64)})
  assert.equal(x.run().status,2)
  assert.match(x.report().targets[0].results[0].reason,/摘要/)
  const y=example(t)
  save(y.index,{...y.row,file:'receipts/missing.json'})
  assert.equal(y.run().status,2)
  assert.match(y.report().targets[0].results[0].reason,/缺失/)
})
test('CLI 输出必测失败，保留原始进程退出码',t=>{
  const x=example(t)
  x.receipt.facts.stored=false
  save(x.index,{...x.row,sha256:save(join(x.input,x.row.file),x.receipt)})
  assert.equal(x.run().status,1)
  assert.equal(x.report().targets[0].results[0].attempts[0].exitCode,0)
})
test('CLI 拒绝路径越界、链接与无效 JSON，无原始内容回显',t=>{
  const x=example(t)
  for(const file of ['../bad','C:/bad','receipts/../plan.json','receipts/C:bad','receipts/a\\b']){
    save(x.index,{...x.row,file})
    assert.equal(x.run().status,3)
  }
  symlinkSync(x.root,join(x.input,'receipts','link'),'junction')
  save(x.index,{...x.row,file:'receipts/link/input/receipts/1.json'})
  assert.equal(x.run().status,3)
  writeFileSync(x.index,'NeverPrintThisValue')
  const result=x.run()
  assert.equal(result.status,3)
  assert.doesNotMatch(result.stderr,/NeverPrintThisValue/)
})
test('CLI preflight 独立分流，阻塞返回 2',t=>{
  const x=example(t)
  save(x.index,[{id:'read'},{id:'run',processes:[{ownedByRun:false}]}])
  const r=cli('preflight','--input',x.index)
  assert.equal(r.status,2)
  assert.deepEqual(JSON.parse(r.stdout).ready,['read'])
})

test('cases 仅输出选中的候选，缺主题或未知主题均不能被当作空计划',()=>{
  const r=cli('cases','--topic','D01','--topic','T01','--topic','D01')
  assert.equal(r.status,0,r.stderr)
  assert.deepEqual(JSON.parse(r.stdout).cases.map(c=>c.id),['T01.late','T01.resume','T01.shutdown','T01.recheck','T01.deadline','D01.hover'])
  assert.equal(cli('cases').status,3)
  assert.equal(cli('cases','--topic','T00').status,3)
})
