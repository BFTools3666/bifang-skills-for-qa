// Local conversion only. Raw facts and machine-specific paths never enter the archive.
import {parseArgs} from 'node:util'
import {mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {aChecks,bChecks} from './pilot-adapters.mjs'
import {hex,check} from '../.agents/skills/bifang-qa/scripts/evaluate.mjs'
import {digest,parse,read,fresh,save,encode} from '../.agents/skills/bifang-qa/scripts/files.mjs'

function convert(){
  const s={type:'string'}
  const {values:{kind,receipt,out}}=parseArgs({options:{kind:s,receipt:s,out:s}})
  check(['a','b'].includes(kind) && receipt && out,'要求 --kind a|b --receipt 回执.json --out 新目录')
  const isA=kind==='a'
  const bytes=read(receipt), doc=parse(bytes), originSha256=digest(bytes)
  const artifactSha256=isA?doc?.candidate?.serviceSha256:doc?.candidateSha256
  check(hex(artifactSha256),'回执缺少已知候选摘要')
  if(isA)check(['migration','retryfix'].includes(doc.candidate.lane) && /^\d{12}$/.test(String(doc.candidate.webBuild))
    && doc.snapshots,'要求试点角色重试回执')
  else check(doc?.steps?.roundTrip,'要求试点备份回执')
  const checks=isA?aChecks(doc):bChecks(doc)
  const knownDev=new Set([
    '1017f056e57bbbb98399166665cac8f7694359342185934279e522a71afc6d0f',
    '02702ecdb9530b497fe35ca6606e0a00f1cf3a7fec2c5df9471683519c42fc46',
    '6c19a8e387ef4df6086b68d5dab322494751d6ec3748889afff97133409330e3'
  ])
  const identity={
    project:isA?'pilot-A':'pilot-B',batch:'replay-'+originSha256.slice(0,16),
    member:isA?'web-'+doc.candidate.webBuild:'desktop',target:isA?'edge-service':'windows-x64',
    channel:knownDev.has(artifactSha256)?'dev':'unverified'
  }
  const scope={environment:isA?'edge-sqlite':'windows-isolated',layer:isA?'e2e':'artifact',
    subject:isA?'role':'documents'}
  const plan=encode({schemaVersion:1,...identity,source:'replay',mode:'focus',artifactSha256,originSha256,
    cases:checks.map(({facts,...meta})=>({...scope,...meta}))})
  const output=fresh(out)
  mkdirSync(join(output,'receipts'))
  save(output,'plan.json',plan)
  const index=[]
  for(const {id:caseId,facts} of checks){
    const attemptId=caseId+'-obs1',file='receipts/'+attemptId+'.json'
    const content=encode({...identity,...scope,caseId,attemptId,planSha256:digest(plan),runtimeSha256:artifactSha256,
      proof:'raw',countsOrigin:'offline-observation',counts:{discovered:1,executed:1,skipped:0,failed:0},
      complete:true,exitCode:0,facts})
    save(output,file,content)
    index.push(JSON.stringify({caseId,attemptId,file,sha256:digest(content)}))
  }
  save(output,'attempts.jsonl',index.join('\n')+'\n')
  console.log(identity.project+' · 已提取 '+index.length+' 条离线观察')
}
try{convert()}catch(e){
  console.error(e.constructor===Error&&!e.code?e.message:'无法转换，请检查参数、回执或输出目录')
  process.exitCode=3
}
