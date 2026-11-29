import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {issueTarget} from '../.github/ai-bot/src/main.js';
import {revisionMarker} from '../.github/ai-bot/src/proposal-state.js';
import { fingerprint, SafeError, isSecurityAuditRequest, auditAllowedPath, allowedPath, config } from '../.github/ai-bot/src/core.js';
import { fixConfig, parsePlan, planHash } from '../.github/ai-bot/src/fix-core.js';
import { prepareFix, generateFix, validateFix, publishFix } from '../.github/ai-bot/src/fix.js';
const cfg=JSON.parse(await readFile(new URL('../.github/ai-bot/config.json',import.meta.url)));
const sha='a'.repeat(40),blobSha='b'.repeat(40);
const source='export const add = (a,b) => a-b;\n';
const fixed='export const add = (a,b) => a+b;\n';
const issue={number:2,state:'open',title:'Fix addition',body:'add(2,3) should return 5',labels:[{name:'ai-fix'}]};
const auditIssue={...issue,title:'このrepoのセキュリティーの監査をして',body:'同梱のセキュリティskillの観点で調査と修正案をお願いします。'};
const target=issueTarget(issue);
function bundle(){return {repo:'a/b',branch:'main',cfg,targets:[{...target,sha,fingerprint:fingerprint(target,sha,cfg)}],context:{files:[{path:'src/add.js',content:source}]}};}
function plan(){return {confidence:'high',summary:'加算を修正します。',changes:[{path:'src/add.js',content:fixed}]};}
async function fixture(fn){
  const dir=await mkdtemp(join(tmpdir(),'ai-fix-test-')),original=process.cwd();
  await mkdir(join(dir,'.github/ai-bot'),{recursive:true});await mkdir(join(dir,'.work'));
  await writeFile(join(dir,'.github/ai-bot/config.json'),JSON.stringify(cfg));
  await writeFile(join(dir,'event.json'),JSON.stringify({repository:{full_name:'a/b'},action:'labeled',label:{name:'ai-fix'},issue:{number:2}}));
  const env={GITHUB_REPOSITORY:'a/b',GITHUB_ACTOR:'owner',GITHUB_REF:'refs/heads/main',GITHUB_SHA:sha,GITHUB_EVENT_NAME:'issues',GITHUB_EVENT_PATH:join(dir,'event.json'),GITHUB_RUN_ID:'123',GITHUB_OUTPUT:join(dir,'output')};
  process.chdir(dir);
  try{await fn({dir,env});}finally{process.chdir(original);await rm(dir,{recursive:true,force:true});}
}
function github({permission='write',prs=[],head=sha,currentIssue=issue,failPR=false}={}){
  const calls=[];
  return {repo:'a/b',calls,path:(tail='')=>`/repos/a/b${tail}`,list:async path=>path.includes('/pulls?')?prs:[],request:async(path,method='GET',body)=>{
    calls.push({path,method,body});
    if(method!=='GET'){
      if(path.endsWith('/pulls') && failPR)throw new SafeError('ACCESS');
      if(path.endsWith('/pulls'))return{number:9,html_url:'https://github.com/a/b/pull/9'};
      return{sha:'c'.repeat(40),number:9};
    }
    if(path==='/repos/a/b')return{private:false,default_branch:'main'};
    if(path.includes('/permission'))return{permission};
    if(path.endsWith('/issues/comments/55'))return{id:55,body:'/ai-fix',user:{type:'User',login:'owner'},issue_url:'https://api.github.com/repos/a/b/issues/2'};
    if(path.endsWith('/issues/2'))return currentIssue;
    if(path.includes('/git/ref/heads/'))return{object:{sha:head}};
    if(path.includes('/git/trees/'))return{tree:[{path:'src/add.js',type:'blob',mode:'100644',size:Buffer.byteLength(source),sha:blobSha}]};
    if(path.includes('/git/blobs/'))return{encoding:'base64',size:Buffer.byteLength(source),content:Buffer.from(source).toString('base64')};
    if(path.includes('/git/commits/'))return{tree:{sha:'d'.repeat(40)}};
    throw new Error(`Unexpected mocked path: ${path}`);
  }};
}
async function artifacts({verified=true,hash,changes=plan()}={}){
  const b=bundle();
  await writeFile('.work/fix-bundle.json',JSON.stringify(b));
  await writeFile('.work/fix-plan.json',JSON.stringify({ok:true,plan:changes}));
  await writeFile('.work/fix-verdict.json',JSON.stringify({ok:verified,hash:hash??planHash(changes),sha,commands:cfg.fix.commands,reason:'テスト失敗'}));
}
async function auditRequest(env,settings=cfg){
  await writeFile('.github/ai-bot/config.json',JSON.stringify(settings));
  await writeFile(env.GITHUB_EVENT_PATH,JSON.stringify({repository:{full_name:'a/b'},action:'created',issue:auditIssue,comment:{id:55,body:'/ai-fix',user:{type:'User',login:'owner'}}}));
  const commandEnv={...env,GITHUB_EVENT_NAME:'issue_comment',AI_API_KEY:'fixture-key'};
  const gh=github({currentIssue:auditIssue});await prepareFix(commandEnv,gh);return{commandEnv,gh};
}
test('Issue security prompts are detected without treating ordinary security feature bugs as audit requests',()=>{
  assert.equal(isSecurityAuditRequest(auditIssue),true);
  assert.equal(isSecurityAuditRequest({title:'セキュリティ監査'}),true);
  assert.equal(isSecurityAuditRequest({body:'Please run a security audit of this repository.'}),true);
  for(const title of ['セキュリティ監査が動かない','Fix addition','security audit job fails'])assert.equal(isSecurityAuditRequest({title}),false);
  assert.equal(auditAllowedPath('.github/ai-bot/src/fix.js',cfg),true);
  assert.equal(allowedPath('.github/ai-bot/src/fix.js',cfg),false);
  for(const path of ['.github/ai-bot/config.json','.github/ai-bot/src/private-key.js','.git/config','src/../.env'])assert.equal(auditAllowedPath(path,cfg),false);
  assert.throws(()=>config({...cfg,securityAudit:{enabled:false,include:['.github/ai-bot/../config.json']}}));
});
test('plain /ai-fix runs an Issue-requested security audit and returns a report PR when no code change is justified',()=>fixture(async({env})=>{
  const {commandEnv,gh}=await auditRequest(env);
  const b=JSON.parse(await readFile('.work/fix-bundle.json','utf8'));assert.equal(b.securityRequest,true);
  await generateFix(commandEnv,{tokyo:async input=>{assert.ok(input.includes('Issueで依頼された静的セキュリティ監査'));assert.ok(input.includes('既存防御'));return JSON.stringify({confidence:'low',summary:'取得範囲内では要検証です。',changes:[]});}});
  await validateFix(commandEnv,{run:async()=>assert.fail('No changes must not execute Docker')});
  await publishFix(commandEnv,gh);
  const files=gh.calls.find(c=>c.method==='POST'&&c.path.endsWith('/git/trees')).body.tree;
  assert.equal(files.length,1);assert.equal(files[0].path,'reports/ai/security-issue-2.md');
  assert.ok(gh.calls.some(c=>c.method==='POST'&&c.path.endsWith('/issues/2/comments')&&c.body.body.includes('pull/9')));
}));
test('an Issue audit still returns a report with fixes disabled, without requiring test commands',()=>fixture(async({env})=>{
  const disabled={...cfg,fix:{...cfg.fix,enabled:false,commands:[]}};
  const {commandEnv,gh}=await auditRequest(env,disabled);
  await generateFix(commandEnv,{tokyo:async()=>JSON.stringify({confidence:'low',summary:'静的な監査結果です。',changes:[]})});
  await validateFix(commandEnv);await publishFix(commandEnv,gh);
  assert.ok(gh.calls.some(c=>c.method==='POST'&&c.path.endsWith('/pulls')));
}));
test('failed Issue audit verification publishes a report only, and stale Issues cannot publish it',()=>fixture(async({env})=>{
  const {commandEnv,gh}=await auditRequest(env);
  await writeFile('.work/fix-plan.json',JSON.stringify({ok:true,plan:plan()}));
  await writeFile('.work/fix-verdict.json',JSON.stringify({ok:false,code:'VALIDATION',stage:'command',checks:[{argv:['npm','test'],exitCode:1,detail:''}]}));
  const stale=github({currentIssue:{...auditIssue,body:'Changed'}});await assert.rejects(publishFix(commandEnv,stale));
  assert.ok(!stale.calls.some(c=>c.method==='POST'&&c.path.endsWith('/pulls')));
  await publishFix(commandEnv,gh);
  const files=gh.calls.find(c=>c.method==='POST'&&c.path.endsWith('/git/trees')).body.tree;
  assert.equal(files.length,1);assert.equal(files[0].path,'reports/ai/security-issue-2.md');assert.ok(files[0].content.includes('"exitCode":1'));
}));
test('fix plans cannot escape allowed existing source or rewrite tests/config/secrets',()=>{
  assert.equal(fixConfig(cfg).enabled,true);
  assert.equal(fixConfig({...cfg,fix:undefined}).enabled,false);
  for(const change of [{path:'../src/add.js',content:fixed},{path:'.github/workflows/fix.yml',content:'x'},{path:'package.json',content:'{}'},{path:'src/add.test.js',content:fixed},{path:'src/new.js',content:fixed},{path:'src/add.js',content:source},{path:'src/add.js',content:'api_key="abcdefghijklmnop"'}])assert.throws(()=>parsePlan({...plan(),changes:[change]},bundle()),SafeError);
  assert.throws(()=>parsePlan({...plan(),confidence:'low'},bundle()),SafeError);
  assert.throws(()=>parsePlan({...plan(),changes:[...plan().changes,...plan().changes]},bundle()),SafeError);
  assert.throws(()=>parsePlan({...plan(),changes:[{path:'src/add.js',content:'x'.repeat(12001)}]},bundle()),SafeError);
  assert.throws(()=>fixConfig({...cfg,fix:{...cfg.fix,commands:[['sh','-c','echo pass']]}}),SafeError);
  assert.throws(()=>fixConfig({...cfg,fix:{...cfg.fix,commands:[['node','--version']]}}),SafeError);
  assert.deepEqual(parsePlan(plan(),bundle()),plan());
});
test('trusted label creates immutable preparation; foreign label and untrusted actor do not',()=>fixture(async({env})=>{
  await prepareFix(env,github());
  const prepared=JSON.parse(await readFile('.work/fix-bundle.json'));
  assert.equal(prepared.targets[0].sha,sha);assert.equal(prepared.context.files[0].path,'src/add.js');
  await assert.rejects(prepareFix(env,github({permission:'read'})),e=>e.code==='ACCESS');
  await assert.rejects(prepareFix({...env,GITHUB_REF:'refs/heads/other'},github()),e=>e.code==='ACCESS');
  const denied=github();await writeFile('event.json',JSON.stringify({action:'labeled',label:{name:'other'}}));
  await prepareFix(env,denied);assert.equal(denied.calls.length,0);
}));
test('existing open bot PR suppresses a new AI proposal',()=>fixture(async({env})=>{
  const gh=github({prs:[{number:9,user:{login:'github-actions[bot]',type:'Bot'},body:`<!-- ai-fix:issue:2 -->\n${revisionMarker(issue)}`,head:{ref:'ai-fix/issue-2-0123456789ab-123',repo:{full_name:'a/b'}},base:{repo:{full_name:'a/b'}}}]});
  await prepareFix(env,gh);await assert.rejects(access('.work/fix-bundle.json'));
}));
test('generation accepts bounded JSON and masks failures without leaking provider errors',()=>fixture(async({env})=>{
  env.AI_API_KEY='fixture-only-key';
  await artifacts();await generateFix(env,{tokyo:async()=>JSON.stringify(plan())});
  assert.deepEqual(JSON.parse(await readFile('.work/fix-plan.json')).plan,plan());
  await generateFix(env,{tokyo:async()=>{throw new Error('dummy-api-key must never be published');}});
  const result=await readFile('.work/fix-plan.json','utf8');assert.ok(!result.includes('dummy-api-key'));assert.equal(JSON.parse(result).ok,false);
  const b=bundle();b.context.files=[];await writeFile('.work/fix-bundle.json',JSON.stringify(b));
  await generateFix(env,{tokyo:async()=>assert.fail('No source: no API call')});
  assert.deepEqual(JSON.parse(await readFile('.work/fix-plan.json')).plan.changes,[]);
}));
test('validation only launches an offline secretless container and binds the verdict to the exact plan',()=>fixture(async({env})=>{
  await artifacts();const calls=[];
  const git=async(file,args)=>{
    if(args[0]==='ls-tree')return{stdout:`100644 blob ${blobSha} 34\tsrc/add.js\n`};
    await writeFile(args.find(a=>a.startsWith('--output=')).slice(9),'mock archive');return{stdout:''};
  };
  const run=async(args,options)=>{calls.push({args,options});return args[0]==='run'?JSON.stringify({version:1,ok:true,stage:'complete',checks:[['node','--check','src/add.js'],...cfg.fix.commands].map(argv=>({argv,exitCode:0,detail:''}))}):'';};
  await validateFix({...env,AI_API_KEY:'dummy-key',GH_TOKEN:'dummy-github-token'},{run,git});
  const verdict=JSON.parse(await readFile('.work/fix-verdict.json'));
  assert.equal(verdict.ok,true);assert.equal(verdict.hash,planHash(plan()));
  const docker=calls[0];assert.ok(docker.args.includes('--network=none'));assert.ok(docker.args.includes('--read-only'));assert.ok(docker.args.includes('--cap-drop=ALL'));
  assert.ok(!JSON.stringify(calls).includes('dummy-key'));assert.ok(!JSON.stringify(calls).includes('dummy-github-token'));assert.ok(!docker.args.includes('--privileged'));
  await validateFix(env,{git,run:async(args)=>{if(args[0]==='run')throw new SafeError('RUNTIME');return '';}});
  assert.equal(JSON.parse(await readFile('.work/fix-verdict.json')).ok,false);
  await validateFix(env,{git,run:async(args)=>args[0]==='run'?JSON.stringify({version:1,ok:false,stage:'dependencies',checks:[]}):''});
  assert.match(JSON.parse(await readFile('.work/fix-verdict.json')).reason,/依存パッケージ/);
}));
test('successful validation creates a dedicated branch and PR, never changes main or merges',()=>fixture(async({env})=>{
  await artifacts();const gh=github();await publishFix(env,gh);
  const writes=gh.calls.filter(c=>c.method!=='GET');
  const ref=writes.find(c=>c.path.endsWith('/git/refs'));
  assert.match(ref.body.ref,/^refs\/heads\/ai-fix\/issue-2-/);assert.ok(!writes.some(c=>c.method==='PATCH' && c.path.includes('refs/heads/main')));
  const tree=writes.find(c=>c.path.endsWith('/git/trees'));
  assert.equal(tree.body.base_tree,'d'.repeat(40));assert.deepEqual(tree.body.tree,[{path:'src/add.js',mode:'100644',type:'blob',content:fixed}]);
  const pr=writes.find(c=>c.path.endsWith('/pulls'));
  assert.equal(pr.body.base,'main');assert.match(pr.body.body,/Closes #2/);assert.match(pr.body.body,/npm test/);
  assert.ok(!writes.some(c=>c.path.endsWith('/merge')));
}));
test('failed validation and stale source report only and create no branch or PR',()=>fixture(async({env})=>{
  await artifacts({verified:false});let gh=github();
  await assert.rejects(publishFix(env,gh),e=>e.code==='VALIDATION');
  assert.deepEqual(gh.calls.filter(c=>c.method!=='GET').map(c=>c.path),['/repos/a/b/issues/2/comments']);
  await artifacts();gh=github({head:'f'.repeat(40)});
  await assert.rejects(publishFix(env,gh),e=>e.code==='STALE');
  assert.ok(!gh.calls.some(c=>c.path.endsWith('/pulls') && c.method==='POST'));
  gh=github({currentIssue:{...issue,body:'changed'}});
  await assert.rejects(publishFix(env,gh),e=>e.code==='STALE');
}));
test('tampered plan, event routing and removed actor permission cannot publish',()=>fixture(async({env})=>{
  await artifacts({hash:'0'.repeat(64)});let gh=github();
  await assert.rejects(publishFix(env,gh),e=>e.code==='OUTPUT');assert.equal(gh.calls.filter(c=>c.method!=='GET').length,0);
  await artifacts();gh=github({permission:'read'});
  await assert.rejects(publishFix(env,gh),e=>e.code==='ACCESS');assert.equal(gh.calls.filter(c=>c.method!=='GET').length,0);
  await writeFile('event.json',JSON.stringify({repository:{full_name:'a/b'},action:'labeled',label:{name:'ai-fix'},issue:{number:3}}));
  gh=github();await assert.rejects(publishFix(env,gh),e=>e.code==='ACCESS');assert.equal(gh.calls.length,0);
}));
test('PR API failure removes its proposal branch and reports the error',()=>fixture(async({env})=>{
  await artifacts();const gh=github({failPR:true});
  await assert.rejects(publishFix(env,gh),e=>e.code==='PR');
  assert.ok(gh.calls.some(c=>c.method==='DELETE' && c.path.includes('/git/refs/heads/ai-fix/issue-2-')));
  assert.ok(gh.calls.some(c=>c.method==='POST' && c.path.endsWith('/issues/2/comments')));
}));


test('no-change proposal reports its reason without a false test failure or any Git writes',()=>fixture(async({env})=>{
  await artifacts({changes:{confidence:'low',summary:'編集できるJavaScriptファイルがありません。',changes:[]}});
  await validateFix(env,{run:async()=>assert.fail('No proposal must not run tests')});
  const verdict=JSON.parse(await readFile('.work/fix-verdict.json'));
  assert.equal(verdict.code,'NO_CHANGES');
  const gh=github();await publishFix(env,gh);
  const writes=gh.calls.filter(c=>c.method!=='GET');
  assert.deepEqual(writes.map(c=>c.path),['/repos/a/b/issues/2/comments']);
  assert.match(writes[0].body.body,/JavaScriptファイルがありません/);
  assert.ok(!writes[0].body.body.includes('構文チェックまたは指定した検証が失敗'));
}));
test('updated Issue bypasses an old proposal and includes its allowed patch as reference',()=>fixture(async({env})=>{
  const old={number:8,user:{login:'github-actions[bot]',type:'Bot'},body:`<!-- ai-fix:issue:2 -->\n${revisionMarker({...issue,body:'old'})}`,head:{ref:'ai-fix/issue-2-0123456789ab-123',repo:{full_name:'a/b'}},base:{repo:{full_name:'a/b'}}};
  const gh=github({prs:[old]}),list=gh.list;
  gh.list=async path=>path.endsWith('/pulls/8/files')?[{filename:'src/add.js',patch:'-old\n+new'}]:list(path);
  await prepareFix(env,gh);
  const prepared=JSON.parse(await readFile('.work/fix-bundle.json'));
  assert.equal(prepared.context.previousProposals[0].number,8);
  assert.equal(prepared.targets[0].revision,issueTarget(issue).revision);
}));

test('invalid AI output stops before validation and stays a generation error through publication',()=>fixture(async({env})=>{
  env.AI_API_KEY='fixture-only-key';
  for(const answer of ['not JSON',JSON.stringify({...plan(),changes:[{path:'.github/workflows/fix.yml',content:'permissions: write-all'}]})]){
    await artifacts();await generateFix(env,{tokyo:async()=>answer});
    const generated=JSON.parse(await readFile('.work/fix-plan.json'));
    assert.equal(generated.ok,false);assert.equal(generated.code,'OUTPUT');
    assert.match(generated.reason,/修正案の生成に失敗/);assert.match(generated.reason,/テストは実行していません/);
    await validateFix(env,{run:async()=>assert.fail('Invalid output must not run Docker'),git:async()=>assert.fail('Invalid output must not archive source')});
    const verdict=JSON.parse(await readFile('.work/fix-verdict.json'));
    assert.equal(verdict.code,'OUTPUT');assert.equal(verdict.stage,'generation');
    const gh=github();
    await assert.rejects(publishFix(env,gh),e=>e.code==='OUTPUT'&&e.phase==='generation');
    const writes=gh.calls.filter(c=>c.method!=='GET');assert.equal(writes.length,1);
    assert.ok(writes[0].path.endsWith('/issues/2/comments'));
    assert.match(writes[0].body.body,/修正案の生成に失敗/);
    assert.ok(!writes[0].body.body.includes('オフライン環境での構文チェックまたは指定した検証が失敗'));
  }
}));
test('provider failure categories survive generation, skipped validation and publication without raw errors',()=>fixture(async({env})=>{
  env.AI_API_KEY='fixture-only-key';
  for(const code of ['AUTH','LIMIT','NETWORK','RUNTIME','CONFIG']){
    await artifacts();await generateFix(env,{tokyo:async()=>{const e=new SafeError(code);e.message='dummy-provider-secret';throw e;}});
    await validateFix(env,{run:async()=>assert.fail('Failed generation must not run tests')});
    assert.equal(JSON.parse(await readFile('.work/fix-verdict.json')).code,code);
    const gh=github();await assert.rejects(publishFix(env,gh),e=>e.code===code&&e.phase==='generation');
    const text=JSON.stringify(gh.calls);assert.ok(!text.includes('dummy-provider-secret'));assert.ok(!text.includes('fixture-only-key'));
    assert.ok(!gh.calls.some(c=>c.method!=='GET'&&!c.path.endsWith('/issues/2/comments')));
  }
}));
test('legacy failed-generation artifacts without a code do not become test failures',()=>fixture(async({env})=>{
  await artifacts();await writeFile('.work/fix-plan.json',JSON.stringify({ok:false,reason:'AIから有効な調査結果を取得できませんでした。'}));
  await writeFile('.work/fix-verdict.json',JSON.stringify({ok:false,reason:'AIから有効な調査結果を取得できませんでした。'}));
  await assert.rejects(publishFix(env,github()),e=>e.code==='OUTPUT'&&e.phase==='generation');
}));

test('AI generation preserves only allowlisted network diagnostics for Issue replies',()=>fixture(async({env})=>{
  await artifacts();
  for(const diagnostic of ['HTTP_503','TIMEOUT','secret-value']){
    await generateFix({...env,AI_API_KEY:'fixture-key'},{tokyo:async()=>{const e=new SafeError('NETWORK');e.diagnostic=diagnostic;throw e;}});
    const result=JSON.parse(await readFile('.work/fix-plan.json','utf8'));
    assert.equal(result.code,'NETWORK');
    assert.equal(result.diagnostic,diagnostic==='secret-value'?undefined:diagnostic);
    assert.ok(!JSON.stringify(result).includes('secret-value'));
    if(diagnostic==='HTTP_503')assert.ok(result.reason.includes('HTTP 503'));
  }
}));

test('HTTP request rejection remains distinct from network errors through generation and publication',()=>fixture(async({env})=>{
  await artifacts();
  await generateFix({...env,AI_API_KEY:'fixture-key'},{tokyo:async()=>{const e=new SafeError('REQUEST');e.diagnostic='HTTP_400';throw e;}});
  const result=JSON.parse(await readFile('.work/fix-plan.json','utf8'));assert.equal(result.code,'REQUEST');assert.ok(!result.reason.includes('通信に失敗'));assert.ok(result.reason.includes('HTTP 400'));
  await writeFile('.work/fix-verdict.json',JSON.stringify({ok:false,code:result.code,reason:result.reason}));
  const gh=github();await assert.rejects(publishFix(env,gh),e=>e.code==='REQUEST');
  assert.ok(gh.calls.some(c=>c.path.endsWith('/issues/2/comments')&&c.body.body.includes('リクエストを拒否')));
}));
