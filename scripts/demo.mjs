import {parseArgs} from 'node:util'
import {mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {check,combine} from '../.agents/skills/bifang-qa/scripts/evaluate.mjs'
import {readBundle,fresh,digest,encode,save} from '../.agents/skills/bifang-qa/scripts/files.mjs'
import {report} from '../.agents/skills/bifang-qa/scripts/report.mjs'

const examples=fileURLToPath(new URL('../examples/',import.meta.url))
const two=n=>String(n).padStart(2,'0')
// A deterministic illustration of boundary sizes, ties, new participants and manual corrections.
function tenantFixture(dir){
  mkdirSync(dir)
  mkdirSync(join(dir,'receipts'))
  const tenants=[10,12,14,16,18,22,24,26,28,30].map((size,i)=>{
    const id='T'+two(i+1)
    const people=Array.from({length:size},(_,j)=>{
      const participant=id+'-P'+two(j+1)
      const points=j===size-1?0:j<2?100:10+(37*j+7*i)%87
      const entries=points===0?[]:[{via:'collect',delta:points}]
      if(j===2) entries.push({via:'manual',delta:-3})
      return {participant,entries,expectedPoints:points-(j===2?3:0)}
    })
    return {id,board:'B'+two(i+1),people}
  })
  const data=encode(tenants)
  save(dir,'tenants.json',data)
  const identity={project:'tenants',batch:'mock-ten',member:'web',target:'mock',channel:'test'}
  const scope={layer:'simulation',environment:'fixture'}
  const cases=tenants.map(({id,people})=>({...scope,id,subject:id,kind:'assertions',
    rule:{keys:['pointsMatch','isolated']},steps:'模拟录入、手动更正、切换租户并读取榜单。',
    expected:'本租户 '+people.length+' 人积分正确，无外租户成员。'}))
  const plan={schemaVersion:1,...identity,mode:'full',source:'fixture',artifactSha256:digest(data),cases}
  const planSha256=digest(encode(plan))
  save(dir,'plan.json',encode(plan))
  const lines=[]
  function attempt(tenant,retry){
    const {id,people}=tenant
    const attemptId=id+(retry?'-2':'-1')
    const file='receipts/'+attemptId+'.json'
    const facts=retry?{
      pointsMatch:people.every(p=>p.entries.reduce((sum,x)=>sum+x.delta,0)===p.expectedPoints),
      isolated:people.every(p=>p.participant.startsWith(id+'-'))
    }:{}
    const content=encode({...identity,...scope,caseId:id,subject:id,attemptId,planSha256,
      runtimeSha256:plan.artifactSha256,proof:'raw',countsOrigin:'offline-observation',
      counts:{discovered:1,executed:1,skipped:0,failed:0},complete:retry,exitCode:retry?0:124,
      observedAt:retry?'2026-12-13T00:01:00Z':'2026-12-13T00:00:00Z',
      previousAttemptId:retry?id+'-1':undefined,facts})
    save(dir,file,content)
    lines.push(JSON.stringify({caseId:id,attemptId,file,sha256:digest(content)}))
  }
  for(const tenant of tenants)attempt(tenant,false)
  for(const tenant of tenants.slice(0,4))attempt(tenant,true)
  save(dir,'attempts.jsonl',lines.join('\n')+'\n')
}

function main(){
  const {values:{out}}=parseArgs({options:{out:{type:'string'}}})
  const root=fresh(out,[examples])
  const fixture=join(root,'tenant-input')
  tenantFixture(fixture)
  for(const [name,code,passed,required,open] of [
    ['a-original',1,0,1,'ROLE-NET'],['a-fixed',0,3,3,''],['b-original',1,4,5,'DATA-EMPTY'],
    ['tenant-partial',2,4,10,'T05,T06,T07,T08,T09,T10']
  ]){
    const input=name==='tenant-partial'?fixture:join(examples,name)
    const t=readBundle(input)
    report(combine([t]),join(root,name),[input])
    console.log([name,t.source,t.decision,t.passed+'/'+t.required,...t.open].join('  '))
    check(t.code===code&&t.passed===passed&&t.required===required&&t.open.join(',')===open,'与预期不一致 '+name)
  }
  console.log('四组对照判定均符合预期。只验证工具，未启动业务项目。')
}
try{main()}catch(e){
  console.error(e.constructor===Error&&!e.code?e.message:'演示失败，请检查参数、样本或输出目录')
  process.exitCode=3
}
