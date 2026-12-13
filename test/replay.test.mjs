import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'

const root=fileURLToPath(new URL('../',import.meta.url))
const run=(name,...args)=>spawnSync(process.execPath,[join(root,'scripts',name+'.mjs'),...args],{encoding:'utf8'})
function temp(t){
  const root=mkdtempSync(join(tmpdir(),'qa-demo-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  return root
}
const load=(file)=>JSON.parse(readFileSync(file,'utf8'))
test('V14 / V18 独立入口复算冻结的三个真实脱敏样本，保持各自证据边界',t=>{
  const dir=temp(t),out=join(dir,'reports')
  const files=['b-original','a-fixed','a-original'].map(x=>join(root,'examples',x))
  const invoke=(files,path)=>run('qa','evaluate',...files.flatMap(x=>['--input',x]),'--out',path)
  assert.equal(invoke(files,out).status,1)
  const doc=load(join(out,'decision.json'))
  assert.equal(doc.targets.length,3)
  assert.ok(doc.targets.every(x=>x.source==='replay' && x.originSha256.length===64))
  const groups=doc.targets.map(t=>[t.required,t.passed,t.code,...t.open]).sort()
  assert.deepEqual(groups,[[1,0,1,'ROLE-NET'],[3,3,0],[5,4,1,'DATA-EMPTY']])
  const out2=join(dir,'reversed')
  assert.equal(invoke(files.reverse(),out2).status,1)
  assert.deepEqual(load(join(out2,'decision.json')),doc)
})
test('V03 一次演示生成十租户合成数据和四份分离报告，复跑不能覆盖目录',t=>{
  const dir=join(temp(t),'demo')
  const result=run('demo','--out',dir)
  assert.equal(result.status,0,result.stderr)
  assert.equal(run('demo','--out',dir).status,3)
  const tenants=load(join(dir,'tenant-input','tenants.json'))
  assert.equal(tenants.length,10)
  assert.equal(new Set(tenants.map(x=>x.id)).size,10)
  assert.ok(tenants.every(x=>x.people.length>=10 && x.people.length<=30))
  const v=load(join(dir,'tenant-partial','decision.json')).targets[0]
  assert.equal(v.source,'fixture')
  assert.deepEqual([v.code,v.required,v.passed,v.attemptCount],[2,10,4,14])
  assert.deepEqual(v.open,tenants.slice(4).map(x=>x.id))
  for(const [sample,code] of [['a-original',1],['a-fixed',0],['b-original',1]]){
    assert.equal(load(join(dir,sample,'decision.json')).code,code)
  }
})
