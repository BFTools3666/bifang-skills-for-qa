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
test('V03 / V18 演示生成三组合成数据和分离报告，合并复算与输入顺序无关，复跑不能覆盖目录',t=>{
  const temporary=temp(t),dir=join(temporary,'demo')
  const result=run('demo','--out',dir)
  assert.equal(result.status,0,result.stderr)
  assert.equal(run('demo','--out',dir).status,3)
  const samples=['passed','failed','partial']
  const tenants=load(join(dir,'input','partial','tenants.json'))
  assert.equal(tenants.length,10)
  assert.equal(new Set(tenants.map(x=>x.id)).size,10)
  const single=samples.map(x=>load(join(dir,x,'decision.json')).targets[0])
  assert.ok(single.every(x=>x.source==='fixture'))
  assert.deepEqual(single.map(x=>[x.code,x.required,x.passed,x.attemptCount]),[[0,10,10,20],[1,10,9,20],[2,10,4,14]])
  assert.deepEqual(single.map(x=>x.open),[[],['T03'],tenants.slice(4).map(x=>x.id)])
  const files=samples.map(x=>join(dir,'input',x))
  const invoke=(files,path)=>run('qa','evaluate',...files.flatMap(x=>['--input',x]),'--out',path)
  const out=join(temporary,'reports'),reversed=join(temporary,'reversed')
  assert.equal(invoke(files,out).status,1)
  const doc=load(join(out,'decision.json'))
  assert.equal(doc.targets.length,3)
  assert.equal(invoke(files.reverse(),reversed).status,1)
  assert.deepEqual(load(join(reversed,'decision.json')),doc)
})
