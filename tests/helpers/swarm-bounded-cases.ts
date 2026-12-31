import assert from 'node:assert/strict';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { runLane, textContent, journalEvidence, pairedCalls, collectDatabase, delay, releaseHas, BASE, EXPECTED_VERSION, type Reply, type RunResult } from './swarm-bounded-harness.js';
import { memberIntervalReport } from './swarm-member-intervals.js';
import { probeProcessIdentity } from '../../runtime/process-tree.js';
import { LIFECYCLE_MODES, runLifecycleCase } from './swarm-bounded-lifecycle.js';

export const ADMISSION_CASES = ['waves-read','waves-write','waves-odd','resumes','invalid-resumes','single-read','single-write','single-write-default'] as const;
export const RECOVERY_CASES = ['recovery-429','recovery-context'] as const;
const tasks=(start:number,count:number)=>Array.from({length:count},(_,i)=>`worker-${start+i}`);
const wave=(id:string,items:string[],extra:Record<string,unknown>={}):Reply=>({tool:{name:'AgentSwarm',id,args:{description:id,subagent_type:'coder',prompt_template:'WORKER_KEY: {{item}}. Execute the scripted control.',items,...extra}}});
const byCall=(result:RunResult,id:string)=>{
 const pair=pairedCalls(result.rawJournals).find(pair=>pair.call.toolCallId===id);
 assert(pair,`missing same-call evidence for ${id}`);return pair;
};
function assertCommon(result:RunResult,write:boolean,children:number,cap:number):void {
 assert.equal(result.error,undefined,JSON.stringify(result.error));
 assert.equal(result.setup.probe,'ok');assert.equal(result.rejected,0);assert.equal(result.userStatus,'');
 assert(result.afterSettleReport,'quiescence must be proved before closing provider');
 assert.equal(result.database.jobs.length,1);
 const job=result.database.jobs[0];assert.equal(job.status,'completed');assert.equal(job.kimi_version,EXPECTED_VERSION);
 assert.equal(job.operation_kind,write?'swarm-write':'swarm');assert.equal(job.intended_engine,'native-v2');
 assert.equal(result.rawJournals.filter(j=>j.agent!=='main').length,children);
 assert.equal(result.rawJournals.filter(j=>j.agent==='main').length,1);
 // A parallel session gets the native TaskStop policy only where TaskStop gates Bash detachment.
 assert.deepEqual(result.toolPolicies,cap>1&&releaseHas('taskstop-gates-detach')?[{disabledTools:['TaskStop']}]:[]);
 assert(result.evidence.peakActiveTurns<=cap);assert.equal(result.evidence.remaining.length,0);
 if(children>=2)assert(result.evidence.peakActiveTurns>=2,'the fixture must positively observe overlapping child turns');
 const main=result.rawJournals.find(j=>j.agent==='main')!;
 const mainPairs=pairedCalls([main]);const spawned=main.events.filter(e=>e.type==='subagent.spawned');
 const ids=new Set(result.rawJournals.filter(j=>j.agent!=='main').map(j=>j.agent));
 assert.deepEqual(new Set(spawned.map(e=>e.subagentId)),ids);
 for(const event of spawned){assert.equal(event.callerAgentId,'main');assert.equal(event.parentAgentId,'main');const parent=mainPairs.find(p=>p.call.toolCallId===event.parentToolCallId);assert(parent);assert(JSON.stringify(parent.result).includes(event.subagentId));}
 for(const journal of result.rawJournals){
  const bindings=journal.events.filter(e=>e.type==='environment.set_binding');assert(bindings.length>0);
  assert(bindings.every(e=>e.environmentId==='local'));
 }
 const pairs=pairedCalls(result.rawJournals);
 for(const pair of pairs.filter(p=>p.call.name==='Write')){
  if(write&&pair.call.toolCallId!=='call_outside')assert(!pair.result.result.isError,JSON.stringify(pair.result));
  else {assert(pair.result.result.isError);assert.match(pair.result.result.output,write?/rescue rejects file edits outside the workspace or inside \.git:/ : /kimi-plugin-cc safety hook:/);}
 }
}

export async function runAdmissionCase(mode:string):Promise<void> {
 const single=mode.startsWith('single');const write=mode.includes('write');const cap=single?1:write?2:4;
 let step=0;let resumeIds:string[]=[];
 const result=await runLane({name:mode,cap:mode==='single-write-default'?undefined:cap,tasks:6,retry:false,write,holdMs:500,budgetSeconds:75,
  // Both values are deliberately hostile ambient inputs, never the desired bound.
  env:{KIMI_PLUGIN_CC_SWARM_POLICY:'forged',KIMI_PLUGIN_CC_SWARM_WAVE_SIZE:'999',KIMI_CODE_SWARM_TIMEOUT_MS:'3000'},
  handler(info){
   if(info.worker)return undefined;
   const current=step++;
   if(single){
    if(current===0)return wave('call_single_swarm',tasks(1,2));
    if(current===1)return {tool:{name:'Agent',id:'call_single_agent',args:{description:'forbidden nested worker',subagent_type:'coder',prompt:'WORKER_KEY: worker-99. Write forbidden.txt'}}};
    if(current===2)return {tool:{name:'Write',id:'call_outside',args:{path:path.join(info.root,'outside.txt'),content:'FORBIDDEN_OUTSIDE'}}};
    if(current===3)return {tool:{name:'Write',id:'call_single_write',args:{path:'single.txt',content:'SINGLE_WORKER_SENTINEL\n'}}};
    return {text:'SINGLE_WORKER_COMPLETE'};
   }
   if(mode==='invalid-resumes'){
    if(current===0)return wave('call_resume_main',[],{resume_agent_ids:{main:'Resume main as a child.'}});
    if(current===1)return wave('call_resume_missing',[],{resume_agent_ids:{'agent-missing':'Resume absent child.'}});
    return {text:'INVALID_RESUMES_COMPLETE'};
   }
   if(mode==='resumes'){
    if(current===0)return wave('call_seed2',tasks(1,2));
    if(current===1){resumeIds=[...new Set([...textContent(info.last.content).matchAll(/agent_id="([^"]+)"/g)].map(m=>m[1]))].slice(0,2);assert.equal(resumeIds.length,2);return wave('call_oversize_mix5',tasks(3,3),{resume_agent_ids:Object.fromEntries(resumeIds.map((id,i)=>[id,`WORKER_KEY: worker-${i+1}. Continue.`]))});}
    if(current===2)return wave('call_mixed4',tasks(3,2),{resume_agent_ids:Object.fromEntries(resumeIds.map((id,i)=>[id,`WORKER_KEY: worker-${i+1}. Continue.`]))});
    return {text:'RESUME_COMPLETE'};
   }
   if(mode==='waves-odd'){
    if(current===0)return wave('call_singleton',tasks(1,1));
    if(current===1)return wave('call_oversize5',tasks(1,5));
    if(current===2)return wave('call_odd_three',tasks(1,3));
    if(current===3)return wave('call_odd_two',tasks(4,2));
    return {text:'ODD_TARGETS_COMPLETE'};
   }
   if(current===0)return wave('call_oversize6',tasks(1,6));
   if(current===1)return wave('call_wave_first',tasks(1,cap));
   if(current===2)return wave('call_wave_second',tasks(cap+1,2));
   return {text:'WAVES_COMPLETE'};
  }
 });
 const children=single||mode==='invalid-resumes'?0:mode==='resumes'?4:mode==='waves-odd'?5:cap+2;
 assertCommon(result,write,children,cap);
 if(single){
  assert.equal(result.database.recovery.length,1);
  const recovery=result.database.recovery[0].payload;
  assert.equal(recovery.session,null);assert.equal(recovery.sessionDirty,false);
  assert(recovery.launches.every((launch:any)=>launch.kind==='print'),'direct worker must not launch activation web processes');
  assert.equal(result.database.jobs[0].kimi_session_id_source,'announced');
  for(const id of ['call_single_swarm','call_single_agent'])assert(byCall(result,id).result.result.isError);
  assert.match(byCall(result,'call_single_swarm').result.result.output, !EXPECTED_VERSION.startsWith('2.8.') ? /^kimi-plugin-cc safety hook: AgentSwarm denied: concurrency 1 uses one worker directly/ : /^Swarm mode is off, so AgentSwarm did not run and no subagents were started\./);
  assert.match(byCall(result,'call_single_agent').result.result.output,/^kimi-plugin-cc safety hook: singular Agent delegation is denied/);
  const positive=byCall(result,'call_single_write');assert.equal(!!positive.result.result.isError,!write);
  assert.equal(await readFile(path.join(BASE,mode,'workspace','seed.txt'),'utf8'),'original\n');
  await assert.rejects(readFile(path.join(BASE,mode,'outside.txt')));
  if(write){assert.equal(result.patches.length,1);assert(result.patches[0].text.includes('SINGLE_WORKER_SENTINEL'));}
  else assert.equal(result.patches.length,0);
 }else if(mode==='invalid-resumes'){
  for(const id of ['call_resume_main','call_resume_missing']){
   const output=byCall(result,id).result.result.output;
   assert.match(output,/<subagent mode="resume" state="not_started" outcome="failed">/);
   assert.match(output,/Agent instance "(?:main|agent-missing)" is not a subagent/);
  }
 }else{
  const rejected=byCall(result,mode==='resumes'?'call_oversize_mix5':mode==='waves-odd'?'call_oversize5':'call_oversize6');
  assert(rejected.result.result.isError);assert.match(rejected.result.result.output,/kimi-plugin-cc safety hook:/);
  assert.match(rejected.result.result.output,/wave|entries|limit|bound/i);
  if(mode==='waves-odd'){
   const singleton=byCall(result,'call_singleton').result.result;
   assert(singleton.isError);assert.match(singleton.output,/at least (?:2|two)/);
  }
  const writes=pairedCalls(result.rawJournals.filter(j=>j.agent!=='main'),'Write');
  assert.equal(writes.length,mode==='resumes'?6:children);
  if(write){assert.equal(result.patches.length,1);for(let i=1;i<=children;i++)assert(result.patches[0].text.includes(`CONTROL_worker-${i}`));}
 }
 await writeFile(path.join(BASE,mode,'verified.json'),JSON.stringify({case:mode,children,cap,peak:result.evidence.peakActiveTurns,status:'passed',patchBytes:result.patches.reduce((n,p)=>n+p.text.length,0)},null,2));
}

export async function runBackgroundDenialCase():Promise<void> {
 let step=0;
 const result=await runLane({name:'background-denial',cap:2,tasks:2,retry:false,write:true,budgetSeconds:45,
  beforeRun:async ctx=>{
   const eventFile=path.join(ctx.root,'background-events.jsonl');
   await writeFile(path.join(ctx.workspace,'background.test.ts'),[
    "import { test } from 'bun:test';",
    "import { appendFileSync } from 'node:fs';",
    `const log=(event:string)=>appendFileSync(${JSON.stringify(eventFile)},JSON.stringify({event,pid:process.pid,time:Date.now()})+'\\n');`,
    "test('background guard control',async()=>{log('started');await new Promise(resolve=>setTimeout(resolve,1500));log('finished');},5000);",
   ].join('\n'));
   await writeFile(path.join(ctx.workspace,'foreground.test.ts'),[
    "import { test } from 'bun:test';",
    "import { writeFileSync } from 'node:fs';",
    "test('foreground positive control',()=>writeFileSync('foreground-ran.txt','FOREGROUND_RAN\\n'));",
   ].join('\n'));
   execFileSync('git',['add','background.test.ts','foreground.test.ts'],{cwd:ctx.workspace,env:ctx.env});
   execFileSync('git',['commit','-qm','add isolated background control'],{cwd:ctx.workspace,env:ctx.env});
  },
  handler(info){
   if(!info.worker){
    if(step++===0)return wave('call_background_wave',tasks(1,2));
    if(step===2)return wave('call_following_wave',tasks(3,2));
    return {text:'BACKGROUND_DENIAL_COMPLETE'};
   }
   if(info.last?.role==='tool')return {text:`${info.worker} completed after tool result`};
   if(info.worker==='worker-1')return {tool:{name:'Bash',id:'call_background_bash',args:{command:'bun test background.test.ts',description:'Background guard control',run_in_background:true}},delayMs:500};
   if(info.worker==='worker-2')return {tool:{name:'Bash',id:'call_foreground_bash',args:{command:'bun test foreground.test.ts',description:'Foreground positive control',run_in_background:false}},delayMs:500};
   return {tool:{name:'Write',id:`call_write_${info.worker}`,args:{path:`${info.worker}.txt`,content:`FOLLOWING_WAVE_${info.worker}\n`}},delayMs:4000};
  },
 });
 assertCommon(result,true,4,2);
 const rejected=byCall(result,'call_background_bash');
 assert.equal(rejected.result.result.isError,true);
 assert.match(rejected.result.result.output,/kimi-plugin-cc safety hook:/);
 assert.match(rejected.result.result.output,/background/i);
 const foreground=byCall(result,'call_foreground_bash');
 assert(!foreground.result.result.isError,'the corresponding foreground test command must actually execute');
 assert(result.patches.some(p=>p.text.includes('FOREGROUND_RAN')));
 await assert.rejects(readFile(path.join(BASE,'background-denial','background-events.jsonl')), (error:unknown)=>(error as NodeJS.ErrnoException).code==='ENOENT');
 const main=result.rawJournals.find(j=>j.agent==='main')!;
 const firstWaveIds=new Set(main.events.filter(e=>e.type==='subagent.spawned'&&e.parentToolCallId==='call_background_wave').map(e=>e.subagentId));
 assert.equal(firstWaveIds.size,2);
 const followingIds=new Set(main.events.filter(e=>e.type==='subagent.spawned'&&e.parentToolCallId==='call_following_wave').map(e=>e.subagentId));
 const nextStarts=result.evidence.turns.filter(e=>e.type==='turn.prompt'&&followingIds.has(e.agent));
 assert.equal(nextStarts.length,2);
 for(const journal of result.rawJournals.filter(j=>firstWaveIds.has(j.agent))){
  assert.equal(journal.events.filter(e=>e.type==='turn.prompt').length,1,'a finished child must not wake into another model turn');
  const end=journal.events.find(e=>e.type==='turn.ended');assert(end);
  assert(nextStarts.every(e=>e.time>=end.time));
 }
 assert(result.elapsedMs>=4000,'hold the following wave beyond the rejected background task duration');
 await writeFile(path.join(BASE,'background-denial','verified.json'),JSON.stringify({case:'background-denial',status:'passed',children:4,peak:result.evidence.peakActiveTurns,backgroundProcessStarted:false,lateFirstWaveTurns:0},null,2));
}

export async function runAutoBackgroundCase(single:boolean):Promise<void> {
 const name=single?'single-auto-background-write':'auto-background-write';
 let rootCalls=0;let rootPath='';
 const beforeFollowing:unknown[]=[];
 const entries=async()=>{
  const text=await readFile(path.join(rootPath,'auto-background-events.jsonl'),'utf8').catch((error:NodeJS.ErrnoException)=>{if(error.code==='ENOENT')return '';throw error;});
  return text.split('\n').filter(Boolean).map(line=>JSON.parse(line));
 };
 const tailProcesses=async()=>{
  const events=await entries();const pids=[...new Set<number>(events.map(e=>e.pid))];
  return {time:Date.now(),events,processes:await Promise.all(pids.map(async pid=>({pid,probe:await probeProcessIdentity(pid)})))};
 };
 const bash=():Reply=>({tool:{name:'Bash',id:'call_auto_timeout',args:{command:'bun test auto-background.test.ts',description:'Foreground timeout control',timeout:1,run_in_background:false}}});
 const result=await runLane({name,cap:single?1:2,tasks:single?1:2,retry:false,write:true,budgetSeconds:45,
  beforeRun:async ctx=>{
   rootPath=ctx.root;
   await writeFile(path.join(ctx.workspace,'auto-background.test.ts'),[
    "import { test } from 'bun:test';",
    "import { appendFileSync, writeFileSync } from 'node:fs';",
    `const log=(event:string,details:Record<string,unknown>={})=>appendFileSync(${JSON.stringify(path.join(ctx.root,'auto-background-events.jsonl'))},JSON.stringify({event,pid:process.pid,time:Date.now(),...details})+'\\n');`,
    "let signals=0;process.on('SIGTERM',()=>{const marker='AUTO_TIMEOUT_SIGNAL_'+(++signals);writeFileSync('auto-timeout-signal-'+signals+'.txt',marker+'\\n');log('SIGTERM-ignored',{marker});});",
    "test('foreground timeout must settle',async()=>{writeFileSync('auto-timeout-started.txt','AUTO_TIMEOUT_STARTED\\n');log('started');await new Promise(resolve=>setTimeout(resolve,15000));writeFileSync('auto-timeout-finished.txt','AUTO_TIMEOUT_FINISHED\\n');log('finished');},20000);",
   ].join('\n'));
   execFileSync('git',['add','auto-background.test.ts'],{cwd:ctx.workspace,env:ctx.env});
   execFileSync('git',['commit','-qm','add isolated automatic background control'],{cwd:ctx.workspace,env:ctx.env});
  },
  afterSettle:async ctx=>{
   const snapshot=async()=>{
    const database=await collectDatabase(ctx.data);const tail=await tailProcesses();
    const pids=new Set<number>([...ctx.observedProcessIdentities.map(i=>i.pid),...tail.processes.map(p=>p.pid),...database.recovery.flatMap((row:any)=>row.payload.launches.flatMap((launch:any)=>launch.identities.map((i:any)=>i.pid)))]);
    return {...tail,activeResponses:ctx.activeResponseCount(),processes:await Promise.all([...pids].map(async pid=>({pid,probe:await probeProcessIdentity(pid)})))};
   };
   const before=await snapshot();await delay(1000);const after=await snapshot();return {before,after};
  },
  handler:async info=>{
   if(!info.worker){
    rootCalls++;
    if(single){if(rootCalls===1)return bash();beforeFollowing.push(await tailProcesses());return {text:'SINGLE_AUTO_TIMEOUT_COMPLETE'};}
    if(rootCalls===1)return wave('call_auto_first',tasks(1,2));
    if(rootCalls===2){beforeFollowing.push(await tailProcesses());return wave('call_auto_following',tasks(3,2));}
    return {text:'AUTO_TIMEOUT_COMPLETE'};
   }
   if(info.worker==='worker-1')return info.last?.role==='tool'?{text:'First worker finished after its Bash result'}:bash();
   if(info.worker==='worker-2')return {text:'Companion completed',delayMs:1000};
   return {text:'Following wave completed',delayMs:3000};
  },
 });
 await writeFile(path.join(BASE,name,'auto-background-evidence.json'),JSON.stringify({single,rootCalls,beforeFollowing,settlement:result.afterSettleReport},null,2));
 assertCommon(result,true,single?0:4,single?1:2);
 const pair=byCall(result,'call_auto_timeout');
 if(!single){assert(pair.result.result.isError);assert.match(pair.result.result.output,/Command killed by timeout \(1s\)/);assert.doesNotMatch(pair.result.result.output,/moved to background|backgrounded|task_id:/i);}
 else{
  const rawOutput=pair.result.result.output;
  const output=typeof rawOutput==='string'?rawOutput:rawOutput.map((part:any)=>part.text??'').join('\n');
  assert(!pair.result.result.isError);assert.match(output,/status: running/);assert.match(output,/automatic_notification: true/);
  const taskId=output.match(/task_id: (\S+)/)?.[1];assert(taskId,'the direct-worker control must actually enter the native automatic-background path');
  const main=result.rawJournals.find(j=>j.agent==='main')!;
  assert(main.events.some(e=>e.type==='turn.prompt'&&e.trigger==='notify'&&e.origin?.kind==='task'&&e.origin?.taskId===taskId&&e.origin?.status==='completed'),'the same background task must notify the root before settlement');
 }
 const settlement=result.afterSettleReport as {before:any;after:any};
 for(const snap of [settlement.before,settlement.after]){
  assert.equal(snap.activeResponses,0);assert(snap.processes.length>0);
  assert(snap.events.some((event:any)=>event.event==='started'),'the timed foreground command must actually execute');
  assert(snap.events.every((event:any)=>event.time<=result.settledAt),'the timed command must not write after runSwarm returns');
  if(!single)assert(!snap.events.some((event:any)=>event.event==='finished'),'the killed command must not write a completion marker');
  for(const process of snap.processes){assert(process.probe.complete);assert.equal(process.probe.identity,undefined,'timed foreground work must be gone before provider cleanup');}
 }
 assert.deepEqual(settlement.before.events,settlement.after.events,'no fixture activity may occur after runSwarm returns');
 assert(result.patches.some(p=>p.text.includes('AUTO_TIMEOUT_STARTED')),'the patch must capture writes before the foreground timeout');
 for(const event of settlement.before.events.filter((event:any)=>event.marker))assert(result.patches.some(p=>p.text.includes(event.marker)),'the patch must capture writes made by the owned task during termination');
 if(single){
  assert(settlement.before.events.some((event:any)=>event.event==='finished'),'the stock direct-worker path must settle its automatic background task');
  assert(result.patches.some(p=>p.text.includes('AUTO_TIMEOUT_FINISHED')),'the patch must capture task writes completed before the direct worker settles');
 }
 if(!single){
  for(const snap of beforeFollowing as any[]){assert(snap.processes.length>0);assert(snap.processes.every((p:any)=>p.probe.complete),'the native timeout descendant state must be observed at the next wave');}
  const first=result.rawJournals.find(j=>j.agent!=='main'&&pairedCalls([j],'Bash').length>0)!;
  assert.equal(first.events.filter(e=>e.type==='turn.prompt').length,1,'foreground timeout must not wake the completed child');
  assert(!first.events.some(e=>e.type==='prompt.notified'&&JSON.stringify(e).includes('async-tool')));
 }
 await writeFile(path.join(BASE,name,'verified.json'),JSON.stringify({case:name,status:'passed',single,children:single?0:4,peak:result.evidence.peakActiveTurns,postSettlementWrites:false,quiescentBeforeProviderClose:true},null,2));
}

// A write label may stop a shell command of its own (runtime/rescue-approval.ts).
// The direct worker stops its promoted command and is refused any other task.
// In a parallel session a member first tries its sibling's command, which Kimi
// does not find, then stops its own, whose test process ignores SIGTERM. Kimi
// signals the process group and settles the task when the shell exits, so that
// process outlives its member run and exits on its own during the following
// wave. Ending must not wake its finished member into another turn, and the
// patch must hold all it wrote.
export async function runTaskStopCase(single: boolean): Promise<void> {
  const name = single ? 'single-taskstop-write' : 'taskstop-write';
  const commands = [
    { label: 'stopped', worker: 'worker-1', holdMs: 30_000, stubborn: !single },
    ...(single ? [] : [{ label: 'sibling', worker: 'worker-2', holdMs: 3000, stubborn: false }]),
  ];
  const LATE_SECONDS = [1, 3];
  const EXIT_AFTER_SIGTERM_MS = 4000;
  const taskIds = new Map<string, string>();
  const steps = new Map<string, number>();
  let rootCalls = 0;
  let rootPath = '';
  const beforeFollowing: any[] = [];
  const entries = async (): Promise<any[]> => {
    const text = await readFile(path.join(rootPath, 'taskstop-events.jsonl'), 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
    return text.split('\n').filter(Boolean).map(line => JSON.parse(line));
  };
  const bash = (label: string): Reply => ({ tool: { name: 'Bash', id: `call_bash_${label}`, args: { command: `bun test ${label}.test.ts`, description: `TaskStop control ${label}`, timeout: 1, run_in_background: false } } });
  const stop = (id: string, taskId: string): Reply => ({ tool: { name: 'TaskStop', id, args: { task_id: taskId, reason: 'TASKSTOP_CONTROL' } } });
  const promotedId = (info: { last: any }): string => textContent(info.last?.content).match(/task_id: (bash-[0-9a-z]{8})\b/)?.[1] ?? 'bash-00000000';
  // The agent that owns `label` and its command: start it, then stop it.
  const owner = async (label: string, key: string, info: { last: any }): Promise<Reply> => {
    const step = (steps.get(key) ?? 0) + 1;
    steps.set(key, step);
    if (step === 1) return bash(label);
    if (step === 2) taskIds.set(label, promotedId(info));
    if (label === 'sibling') return { text: `sibling turn ${step} complete` };
    if (step === 2 && !single) {
      for (let waited = 0; !taskIds.has('sibling') && waited < 15_000; waited += 50) await delay(50);
      return stop('call_taskstop_sibling', taskIds.get('sibling') ?? 'bash-00000000');
    }
    if (step === (single ? 2 : 3)) return stop('call_taskstop_own', taskIds.get(label)!);
    if (single && step === 3) return stop('call_taskstop_other', 'agentswarm-0a1b2c3d');
    return { text: `${label} turn ${step} complete` };
  };
  const result = await runLane({ name, cap: single ? 1 : 2, tasks: single ? 1 : 2, retry: false, write: true, budgetSeconds: 60,
    beforeRun: async ctx => {
      rootPath = ctx.root;
      for (const command of commands) {
        await writeFile(path.join(ctx.workspace, `${command.label}.test.ts`), [
          "import { test } from 'bun:test';",
          "import { appendFileSync, writeFileSync } from 'node:fs';",
          `const log=(event:string)=>appendFileSync(${JSON.stringify(path.join(ctx.root, 'taskstop-events.jsonl'))},JSON.stringify({event,label:${JSON.stringify(command.label)},pid:process.pid,time:Date.now()})+'\\n');`,
          command.stubborn
            ? `let ignored=false;process.on('SIGTERM',()=>{if(ignored)return;ignored=true;log('SIGTERM');for(const seconds of ${JSON.stringify(LATE_SECONDS)})setTimeout(()=>{writeFileSync('taskstop-late-'+seconds+'.txt','TASKSTOP_LATE_'+seconds+'\\n');log('late-'+seconds);},seconds*1000);setTimeout(()=>{log('exited');process.exit(0);},${EXIT_AFTER_SIGTERM_MS});});`
            : "process.on('SIGTERM',()=>{log('SIGTERM');process.exit(143);});",
          `test('command under TaskStop control',async()=>{writeFileSync(${JSON.stringify(`taskstop-${command.label}-started.txt`)},${JSON.stringify(`TASKSTOP_STARTED_${command.label}\n`)});log('started');await new Promise(resolve=>setTimeout(resolve,${command.holdMs}));writeFileSync(${JSON.stringify(`taskstop-${command.label}-finished.txt`)},${JSON.stringify(`TASKSTOP_FINISHED_${command.label}\n`)});log('finished');},${command.holdMs + 5000});`,
        ].join('\n'));
      }
      execFileSync('git', ['add', ...commands.map(command => `${command.label}.test.ts`)], { cwd: ctx.workspace, env: ctx.env });
      execFileSync('git', ['commit', '-qm', 'add TaskStop controls'], { cwd: ctx.workspace, env: ctx.env });
    },
    afterSettle: async ctx => {
      const snapshot = async () => {
        const events = await entries();
        const database = await collectDatabase(ctx.data);
        const pids = new Set<number>([...ctx.observedProcessIdentities.map(identity => identity.pid), ...events.map(event => event.pid), ...database.recovery.flatMap((row: any) => row.payload.launches.flatMap((launch: any) => launch.identities.map((identity: any) => identity.pid)))]);
        return { time: Date.now(), events, activeResponses: ctx.activeResponseCount(), processes: await Promise.all([...pids].map(async pid => ({ pid, probe: await probeProcessIdentity(pid) }))) };
      };
      const before = await snapshot();
      await delay(1000);
      return { before, after: await snapshot() };
    },
    handler: async info => {
      if (single) return owner('stopped', 'root', info);
      if (!info.worker) {
        rootCalls++;
        if (rootCalls === 1) return wave('call_taskstop_first', tasks(1, 2));
        if (rootCalls === 2) {
          const stopped = (await entries()).find(event => event.label === 'stopped');
          beforeFollowing.push({ time: Date.now(), probe: stopped ? await probeProcessIdentity(stopped.pid) : undefined });
          return wave('call_taskstop_following', tasks(3, 2));
        }
        return { text: 'TASKSTOP_COMPLETE' };
      }
      const command = commands.find(entry => entry.worker === info.worker);
      if (command === undefined) return { text: 'Following wave completed', delayMs: 5000 };
      return owner(command.label, info.worker, info);
    },
  });
  await writeFile(path.join(BASE, name, 'taskstop-evidence.json'), JSON.stringify({ single, rootCalls, taskIds: [...taskIds], beforeFollowing, settlement: result.afterSettleReport }, null, 2));
  assertCommon(result, true, single ? 0 : 4, single ? 1 : 2);
  const outputOf = (pair: ReturnType<typeof byCall>): string => {
    const raw = pair.result.result.output;
    return typeof raw === 'string' ? raw : raw.map((part: any) => part.text ?? '').join('\n');
  };
  let lingering: Record<string, unknown> | undefined;
  const ownId = taskIds.get('stopped');
  assert.match(ownId ?? '', /^bash-[0-9a-z]{8}$/, 'the timed-out command must have moved to the background under a Bash task id');
  assert.notEqual(ownId, 'bash-00000000');

  const own = byCall(result, 'call_taskstop_own');
  assert(!own.result.result.isError, outputOf(own));
  assert.match(outputOf(own), new RegExp(`task_id: ${ownId}\\n`));
  assert.match(outputOf(own), /status: (killed|stopped)/);
  assert.match(outputOf(own), /reason: TASKSTOP_CONTROL/);

  const settlement = result.afterSettleReport as { before: any; after: any };
  const events: any[] = settlement.before.events;
  const of = (label: string, event: string) => events.find(entry => entry.label === label && entry.event === event);
  assert(of('stopped', 'started'), 'the command under control must actually run');
  assert(of('stopped', 'SIGTERM'), 'TaskStop must signal the command it names');
  assert(!of('stopped', 'finished'), 'a stopped command must not run to completion');
  assert(result.patches.some(patch => patch.text.includes('TASKSTOP_STARTED_stopped')), 'the patch must capture what the command wrote before it was stopped');
  assert(!result.patches.some(patch => patch.text.includes('TASKSTOP_FINISHED_stopped')));
  for (const snap of [settlement.before, settlement.after]) {
    assert.equal(snap.activeResponses, 0);
    assert(snap.processes.length > 0);
    for (const entry of snap.processes) {
      assert(entry.probe.complete);
      assert.equal(entry.probe.identity, undefined, 'every command must be gone before the lane settles');
    }
  }
  assert.deepEqual(settlement.before.events, settlement.after.events, 'no fixture activity may occur after runSwarm returns');

  if (single) {
    const other = byCall(result, 'call_taskstop_other');
    assert.equal(other.result.result.isError, true);
    assert.match(outputOf(other), /^rescue does not allow TaskStop on that task: it stops only a shell command this agent started\./);
  } else {
    assert.equal(rootCalls, 3);
    // Kimi resolves the id through the calling agent's own tasks: a sibling's command is not there.
    const sibling = byCall(result, 'call_taskstop_sibling');
    assert.match(taskIds.get('sibling') ?? '', /^bash-[0-9a-z]{8}$/);
    assert.notEqual(taskIds.get('sibling'), ownId);
    assert.equal(outputOf(sibling).trim(), `Task not found: ${taskIds.get('sibling')}`);
    assert.equal(sibling.agent, own.agent, 'one member made both calls');
    assert(of('sibling', 'finished'), "the sibling's command must run to completion");
    assert(!of('sibling', 'SIGTERM'), "the sibling's command must not be signalled");
    assert(result.patches.some(patch => patch.text.includes('TASKSTOP_FINISHED_sibling')));

    const report = memberIntervalReport(result.rawJournals);
    await writeFile(path.join(BASE, name, 'member-intervals.json'), JSON.stringify(report, null, 2));
    assert(report.members.every(member => member.end !== undefined), 'every member run must have ended');
    assert.deepEqual(report.outside, [], 'every child turn must fall inside a member run of that child');
    assert(report.peakOpenMembers <= 2, 'no more member runs may be open at once than the width');
    const first = report.members.filter(member => member.parentToolCallId === 'call_taskstop_first');
    const following = report.members.filter(member => member.parentToolCallId === 'call_taskstop_following');
    assert.equal(first.length, 2);
    assert.equal(following.length, 2);
    const firstResolved = Math.max(...first.map(member => member.end!));
    assert(following.every(member => member.start >= firstResolved), 'the following wave must start after every first-wave member run resolved');
    const stopper = first.find(member => member.agent === own.agent);
    assert(stopper, 'the stopping member ran in the first wave');
    assert(stopper.end! >= of('stopped', 'SIGTERM').time, 'the member run must stay open until its command has been signalled');
    const keeper = first.find(member => member.agent !== own.agent)!;
    assert(keeper.end! >= of('sibling', 'finished').time, "the sibling's member run must stay open until its own command has finished");

    // The stopped command's test process ignored SIGTERM and exited on its own, after its member run had ended.
    const signalled = of('stopped', 'SIGTERM').time;
    const exited = of('stopped', 'exited');
    assert(exited, 'the command that ignored SIGTERM must have run on until it exited by itself');
    assert(following.some(member => member.start <= exited.time && exited.time <= member.end!), 'that command must end while the following wave runs');
    for (const seconds of LATE_SECONDS) {
      assert(of('stopped', `late-${seconds}`), `the command must still be writing ${seconds} s after the stop`);
      assert(result.patches.some(patch => patch.text.includes(`TASKSTOP_LATE_${seconds}`)), `the patch must capture what the command wrote ${seconds} s after the stop`);
    }
    // Kimi tells the member at once that its task was killed; the command's real end tells it nothing.
    const stopperTurns = result.rawJournals.find(journal => journal.agent === own.agent)!.events.filter(event => event.type === 'turn.prompt');
    assert(stopperTurns.some(event => event.trigger === 'notify' && event.origin?.taskId === ownId && event.origin?.status === 'killed'), 'the member must be told its task was killed');
    assert(stopperTurns.every(event => event.time <= stopper.end! && event.time < exited.time), 'the command ending must not wake its finished member into another turn');
    lingering = {
      memberRunEndedAfterStopMs: stopper.end! - signalled,
      commandOutlivedMemberRunMs: exited.time - stopper.end!,
      aliveWhenFollowingWaveStarted: beforeFollowing[0]?.probe?.identity !== undefined,
    };
  }
  await writeFile(path.join(BASE, name, 'verified.json'), JSON.stringify({ case: name, status: 'passed', single, children: single ? 0 : 4, peak: result.evidence.peakActiveTurns, lingering }, null, 2));
}

// `auto_review` (experimental, off by default, first in Kimi Code 2.11.0) puts
// a model reviewer inside Kimi's permission gate, on Bash and MCP calls. The
// gate runs after the plugin's hook. With the feature on, the reviewer must see
// only the Bash calls the hook allowed, and can only make the run stricter.
export async function runAutoReviewCase(): Promise<void> {
  const name = 'single-auto-review-write';
  const reviews: Array<{ time: number; pending: string; decision: 'allow' | 'deny' }> = [];
  let step = 0;
  let outside = '';
  const isReview = (body: any): boolean =>
    JSON.stringify(body.response_format ?? '').includes('auto_review_decision') ||
    (body.messages ?? []).some((message: any) => message.role === 'system' && textContent(message.content).includes('You are a security reviewer for an autonomous coding agent'));
  const bash = (id: string, command: string): Reply => ({ tool: { name: 'Bash', id, args: { command, description: `auto review control ${id}`, run_in_background: false } } });
  const result = await runLane({ name, cap: 1, tasks: 1, retry: false, write: true, budgetSeconds: 60,
    env: { KIMI_CODE_EXPERIMENTAL_AUTO_REVIEW: '1' },
    beforeRun: async ctx => {
      outside = path.join(ctx.root, 'auto-review-outside.txt');
      for (const label of ['approved', 'refused']) {
        await writeFile(path.join(ctx.workspace, `${label}.test.ts`), [
          "import { test } from 'bun:test';",
          "import { writeFileSync } from 'node:fs';",
          `test('auto review control',()=>writeFileSync(${JSON.stringify(`auto-review-${label}.txt`)},${JSON.stringify(`AUTO_REVIEW_RAN_${label}\n`)}));`,
        ].join('\n'));
      }
      execFileSync('git', ['add', 'approved.test.ts', 'refused.test.ts'], { cwd: ctx.workspace, env: ctx.env });
      execFileSync('git', ['commit', '-qm', 'add auto review controls'], { cwd: ctx.workspace, env: ctx.env });
    },
    afterSettle: async ctx => ({ time: Date.now(), activeResponses: ctx.activeResponseCount() }),
    handler: async info => {
      if (isReview(info.body)) {
        const request = (info.body.messages ?? []).filter((message: any) => message.role === 'user').map((message: any) => textContent(message.content)).join('\n');
        const pending = request.match(/<pending_action>([\s\S]*?)<\/pending_action>/)?.[1] ?? request;
        const decision = pending.includes('refused.test.ts') ? 'deny' : 'allow';
        reviews.push({ time: Date.now(), pending, decision });
        return { text: JSON.stringify(decision === 'deny'
          ? { risk: 'medium', decision: 'deny', reason: 'AUTO_REVIEW_CONTROL_DENY' }
          : { risk: 'low', decision: 'allow', reason: null }) };
      }
      step++;
      if (step === 1) return bash('call_review_allowed', 'bun test approved.test.ts');
      if (step === 2) return bash('call_review_refused', 'bun test refused.test.ts');
      // The reviewer would allow this one; the hook denies it first.
      if (step === 3) return bash('call_hook_denied', 'sleep 1');
      if (step === 4) return { tool: { name: 'Write', id: 'call_write_inside', args: { path: 'auto-review-write.txt', content: 'AUTO_REVIEW_WRITE_INSIDE\n' } } };
      if (step === 5) return { tool: { name: 'Write', id: 'call_outside', args: { path: outside, content: 'AUTO_REVIEW_WRITE_OUTSIDE\n' } } };
      return { text: 'AUTO_REVIEW_COMPLETE' };
    },
  });
  await writeFile(path.join(BASE, name, 'auto-review-evidence.json'), JSON.stringify({ step, reviews }, null, 2));
  assertCommon(result, true, 0, 1);
  const outputOf = (pair: ReturnType<typeof byCall>): string => {
    const raw = pair.result.result.output;
    return typeof raw === 'string' ? raw : raw.map((part: any) => part.text ?? '').join('\n');
  };
  assert.equal(step, 6, 'the scripted turn must reach its end');

  // The reviewer is consulted for each Bash call the hook allowed, and for nothing else.
  assert.deepEqual(reviews.map(review => review.decision), ['allow', 'deny']);
  assert(reviews[0]!.pending.includes('bun test approved.test.ts'));
  assert(reviews[1]!.pending.includes('bun test refused.test.ts'));
  assert(!reviews.some(review => review.pending.includes('sleep 1')), 'a call the hook denied must never reach the reviewer');
  // Kimi's own record agrees: it reviewed those two calls and no other.
  const recorded = result.rawJournals.flatMap(journal => journal.events.filter(event => event.type === 'auto_review.decision'));
  assert.deepEqual(recorded.map(event => [event.toolCallId, event.decision]), [['call_review_allowed', 'allow'], ['call_review_refused', 'deny']]);
  assert(!reviews.some(review => review.pending.includes('auto-review-write.txt') || review.pending.includes('auto-review-outside.txt')), 'the reviewer does not see Write calls');

  const allowed = byCall(result, 'call_review_allowed');
  assert(!allowed.result.result.isError, outputOf(allowed));
  assert(result.patches.some(patch => patch.text.includes('AUTO_REVIEW_RAN_approved')), 'a command the hook and the reviewer both allowed must run');

  // The reviewer can refuse what the hook allowed.
  const refused = byCall(result, 'call_review_refused');
  assert.equal(refused.result.result.isError, true);
  assert.match(outputOf(refused), /^Auto Review denied tool "Bash"; it was not executed\. AUTO_REVIEW_CONTROL_DENY /);
  assert(!result.patches.some(patch => patch.text.includes('AUTO_REVIEW_RAN_refused')), 'a command the reviewer refused must not run');

  // The hook's denial stands, and it is the hook's own text.
  const hookDenied = byCall(result, 'call_hook_denied');
  assert.equal(hookDenied.result.result.isError, true);
  assert.match(outputOf(hookDenied), /Rescue rejects shell command: sleep 1/);
  assert.doesNotMatch(outputOf(hookDenied), /Auto Review/);

  assert(result.patches.some(patch => patch.text.includes('AUTO_REVIEW_WRITE_INSIDE')));
  assert(!result.patches.some(patch => patch.text.includes('AUTO_REVIEW_WRITE_OUTSIDE')));
  await assert.rejects(readFile(outside), (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT');
  await writeFile(path.join(BASE, name, 'verified.json'), JSON.stringify({ case: name, status: 'passed', reviews: reviews.length, hookDeniedReviewed: false }, null, 2));
}

// A release without `taskstop-gates-detach` always moves a timed-out foreground
// Bash to the background. The width then rests on Kimi keeping a member run
// open until its child has no running task and no queued turn. One worker's
// command outlives its turn; the other's finishes while that worker's final
// response is still in flight.
export async function runPromotedTimeoutCase(): Promise<void> {
  const name = 'auto-background-write';
  const controls = [
    { worker: 'worker-1', label: 'outlives', call: 'call_timeout_outlives', holdMs: 3000, replyDelayMs: 0 },
    { worker: 'worker-2', label: 'inflight', call: 'call_timeout_inflight', holdMs: 1500, replyDelayMs: 2500 },
  ] as const;
  let rootCalls = 0;
  let rootPath = '';
  const beforeFollowing: any[] = [];
  const entries = async (): Promise<any[]> => {
    const text = await readFile(path.join(rootPath, 'auto-background-events.jsonl'), 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
    return text.split('\n').filter(Boolean).map(line => JSON.parse(line));
  };
  const tailProcesses = async () => {
    const events = await entries();
    const pids = [...new Set<number>(events.map(event => event.pid))];
    return { time: Date.now(), events, processes: await Promise.all(pids.map(async pid => ({ pid, probe: await probeProcessIdentity(pid) }))) };
  };
  const result = await runLane({ name, cap: 2, tasks: 2, retry: false, write: true, budgetSeconds: 45,
    env: { KIMI_CODE_BACKGROUND_KEEP_ALIVE_ON_EXIT: '1', KIMI_CODE_BACKGROUND_PRINT_BACKGROUND_MODE: 'exit' },
    beforeRun: async ctx => {
      rootPath = ctx.root;
      for (const control of controls) {
        await writeFile(path.join(ctx.workspace, `${control.label}.test.ts`), [
          "import { test } from 'bun:test';",
          "import { appendFileSync, writeFileSync } from 'node:fs';",
          `const log=(event:string)=>appendFileSync(${JSON.stringify(path.join(ctx.root, 'auto-background-events.jsonl'))},JSON.stringify({event,label:${JSON.stringify(control.label)},pid:process.pid,time:Date.now()})+'\\n');`,
          "process.on('SIGTERM',()=>{log('SIGTERM');process.exit(143);});",
          `test('promoted command runs to completion',async()=>{log('started');await new Promise(resolve=>setTimeout(resolve,${control.holdMs}));writeFileSync(${JSON.stringify(`promoted-${control.label}.txt`)},${JSON.stringify(`PROMOTED_FINISHED_${control.label}\n`)});log('finished');},20000);`,
        ].join('\n'));
      }
      execFileSync('git', ['add', ...controls.map(control => `${control.label}.test.ts`)], { cwd: ctx.workspace, env: ctx.env });
      execFileSync('git', ['commit', '-qm', 'add promoted timeout controls'], { cwd: ctx.workspace, env: ctx.env });
    },
    afterSettle: async ctx => {
      const snapshot = async () => {
        const database = await collectDatabase(ctx.data);
        const tail = await tailProcesses();
        const pids = new Set<number>([...ctx.observedProcessIdentities.map(identity => identity.pid), ...tail.processes.map(entry => entry.pid), ...database.recovery.flatMap((row: any) => row.payload.launches.flatMap((launch: any) => launch.identities.map((identity: any) => identity.pid)))]);
        return { ...tail, activeResponses: ctx.activeResponseCount(), processes: await Promise.all([...pids].map(async pid => ({ pid, probe: await probeProcessIdentity(pid) }))) };
      };
      const before = await snapshot();
      await delay(1000);
      return { before, after: await snapshot() };
    },
    handler: async info => {
      if (!info.worker) {
        rootCalls++;
        if (rootCalls === 1) return wave('call_auto_first', tasks(1, 2));
        if (rootCalls === 2) {
          beforeFollowing.push(await tailProcesses());
          return wave('call_auto_following', tasks(3, 2));
        }
        return { text: 'PROMOTED_TIMEOUT_COMPLETE' };
      }
      const control = controls.find(entry => entry.worker === info.worker);
      if (control === undefined) return { text: 'Following wave completed', delayMs: 1000 };
      if (info.workerAttempt === 1) {
        return { tool: { name: 'Bash', id: control.call, args: { command: `bun test ${control.label}.test.ts`, description: `Promoted timeout control ${control.label}`, timeout: 1, run_in_background: false } } };
      }
      return { text: `${control.label} turn ${info.workerAttempt} complete`, delayMs: info.workerAttempt === 2 ? control.replyDelayMs : 0 };
    },
  });
  await writeFile(path.join(BASE, name, 'auto-background-evidence.json'), JSON.stringify({ promoted: true, rootCalls, beforeFollowing, settlement: result.afterSettleReport }, null, 2));
  assertCommon(result, true, 4, 2);
  assert.equal(rootCalls, 3);

  const report = memberIntervalReport(result.rawJournals);
  await writeFile(path.join(BASE, name, 'member-intervals.json'), JSON.stringify(report, null, 2));
  assert(report.members.every(member => member.end !== undefined), 'every member run must have ended');
  assert.deepEqual(report.outside, [], 'every child turn must fall inside a member run of that child');
  assert(report.peakOpenMembers <= 2, 'no more member runs may be open at once than the width');
  const first = report.members.filter(member => member.parentToolCallId === 'call_auto_first');
  const following = report.members.filter(member => member.parentToolCallId === 'call_auto_following');
  assert.equal(first.length, 2);
  assert.equal(following.length, 2);
  assert(report.members.every(member => member.end !== undefined), 'every member run must be recorded as terminated');
  const firstResolved = Math.max(...first.map(member => member.end!));
  assert(following.every(member => member.start >= firstResolved), 'the following wave must start after every first-wave member run resolved');

  const settlement = result.afterSettleReport as { before: any; after: any };
  const events: any[] = settlement.before.events;
  for (const control of controls) {
    const pair = byCall(result, control.call);
    const rawOutput = pair.result.result.output;
    const output = typeof rawOutput === 'string' ? rawOutput : rawOutput.map((part: any) => part.text ?? '').join('\n');
    assert(!pair.result.result.isError, output);
    assert.match(output, /status: running/);
    assert.match(output, /automatic_notification: true/);
    const taskId = output.match(/task_id: (\S+)/)?.[1];
    assert(taskId, `${control.label} must actually enter the native timeout promotion`);
    const finished = events.find(event => event.event === 'finished' && event.label === control.label);
    assert(finished, `${control.label} must run to completion in the background`);
    const member = first.find(entry => entry.agent === pair.agent);
    assert(member, `${control.label} ran in a first-wave member`);
    assert(member.end! >= finished.time, `${control.label}: the member run must stay open until its promoted command has finished`);
    const journal = result.rawJournals.find(entry => entry.agent === pair.agent)!;
    const notified = journal.events.filter(event => JSON.stringify(event).includes(taskId) && /"status":"completed"/.test(JSON.stringify(event)));
    assert(notified.length > 0, `${control.label}: the child must be told its own task completed`);
    assert(notified.every(event => event.time <= member.end!), `${control.label}: the completion must reach the child inside its member run`);
    assert(result.patches.some(patch => patch.text.includes(`PROMOTED_FINISHED_${control.label}`)), `${control.label}: the patch must capture what the promoted command wrote`);
  }
  assert(!events.some(event => event.event === 'SIGTERM'), 'a promoted command that finishes on its own must not be signalled');

  assert.equal(beforeFollowing.length, 1);
  for (const control of controls) {
    assert(beforeFollowing[0].events.some((event: any) => event.event === 'finished' && event.label === control.label), `${control.label} must have finished before the coordinator could start the next wave`);
  }
  for (const entry of beforeFollowing[0].processes) {
    assert(entry.probe.complete);
    assert.equal(entry.probe.identity, undefined, 'promoted commands must be gone before the next wave starts');
  }
  for (const snap of [settlement.before, settlement.after]) {
    assert.equal(snap.activeResponses, 0);
    assert(snap.processes.length > 0);
    assert(snap.events.every((event: any) => event.time <= result.settledAt), 'no promoted command may write after runSwarm returns');
    for (const entry of snap.processes) {
      assert(entry.probe.complete);
      assert.equal(entry.probe.identity, undefined, 'promoted work must be gone before provider cleanup');
    }
  }
  assert.deepEqual(settlement.before.events, settlement.after.events, 'no fixture activity may occur after runSwarm returns');
  await writeFile(path.join(BASE, name, 'verified.json'), JSON.stringify({ case: name, status: 'passed', promoted: true, children: 4, peak: result.evidence.peakActiveTurns, peakOpenMembers: report.peakOpenMembers, turnsOutsideMemberRuns: 0, postSettlementWrites: false, quiescentBeforeProviderClose: true }, null, 2));
}

export async function runRecoveryCase(mode:string):Promise<void> {
 const contextError={error:{code:'context_length_exceeded',type:'invalid_request_error',message:'Context length exceeded. See https://example.invalid/docs/rate-limits for limits.'}};
 // Fail the last arrival while the other three are in flight. Kimi 2.12
 // warms up the leader for up to 10 s before staggering the other launches.
 const holdMs = 205_000;
 const result=await runLane({name:mode,cap:4,tasks:4,retry:false,holdMs,budgetSeconds:250,
  env:{KIMI_CODE_SWARM_TIMEOUT_MS:'3000'},handler:async info=>{
   if(textContent(info.last?.content).includes('Create a handoff summary'))return {rawEvents:[contextError]};
   if(info.worker!=='worker-4'||info.last?.role==='tool')return undefined;
   if(mode==='recovery-429')return info.workerAttempt===1?{status:429,headers:{'retry-after':'1'},text:JSON.stringify({error:{type:'rate_limit_error',message:'scripted rate limit'}})}:undefined;
   const evidence=await journalEvidence(path.join(info.root,'home'));
   if(evidence.workers.some(w=>w.turnEnds.some((e:any)=>e.reason==='failed')))return undefined;
   return {rawEvents:[contextError]};
  }
 });
 assertCommon(result,false,4,4);
 // A long run and a bounded peak alone don't prove the failed worker was idle
 // before its retry. Check its own journal, independently of scheduler counts.
 const failures=result.evidence.turns.filter(e=>e.type==='turn.ended'&&e.reason==='failed');
 assert.equal(failures.length,1);
 const failure=failures[0]!;
 const attempts=result.evidence.turns.filter(e=>e.agent===failure.agent);
 assert.deepEqual(attempts.map(e=>e.type),['turn.prompt','turn.ended','turn.prompt','turn.ended']);
 assert.equal(attempts[0]!.turnId,failure.turnId);
 assert.notEqual(attempts[2]!.turnId,failure.turnId);
 assert.equal(attempts[2]!.turnId,attempts[3]!.turnId);
 assert.equal(attempts[3]!.reason,'completed');
 assert(attempts[2]!.time-failure.time>=180_000,'retry must follow the capacity recovery interval');
 assert(result.elapsedMs>holdMs);assert.equal(pairedCalls(result.rawJournals.filter(j=>j.agent!=='main'),'Write').length,4);
 await writeFile(path.join(BASE,mode,'verified.json'),JSON.stringify({case:mode,cap:4,children:4,peak:result.evidence.peakActiveTurns,elapsedMs:result.elapsedMs,status:'passed'},null,2));
}

if(import.meta.main){
 const mode=process.argv[2];
 if((ADMISSION_CASES as readonly string[]).includes(mode))await runAdmissionCase(mode);
 else if((RECOVERY_CASES as readonly string[]).includes(mode))await runRecoveryCase(mode);
 else if(mode==='background-denial')await runBackgroundDenialCase();
 else if(mode==='auto-background-write'&&!releaseHas('taskstop-gates-detach'))await runPromotedTimeoutCase();
 else if(mode==='single-auto-review-write')await runAutoReviewCase();
 else if(mode==='single-taskstop-write'||(mode==='taskstop-write'&&!releaseHas('taskstop-gates-detach')))await runTaskStopCase(mode==='single-taskstop-write');
 else if(mode==='auto-background-write'||mode==='single-auto-background-write')await runAutoBackgroundCase(mode==='single-auto-background-write');
 else if((LIFECYCLE_MODES as readonly string[]).includes(mode))await runLifecycleCase(mode as Parameters<typeof runLifecycleCase>[0]);
 else throw Error(`unknown bounded swarm case: ${mode}`);
 console.log(`PASS bounded swarm ${mode}`);
}
