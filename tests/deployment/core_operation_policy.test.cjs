const { describe } = require('node:test');

// Await each domain block so its hooks and global fixtures finish before the next.

// core_operation_inspection.test.cjs
describe("core_operation_inspection", () => {
    const test=require('node:test');
    const assert=require('node:assert/strict');
    const fs=require('node:fs');
    const os=require('node:os');
    const path=require('node:path');
    const {inspectExecutors,acquireInspected}=require('../installer/desktop/operation-inspection');
    const session={operationId:'op',jobs:[{jobId:'one',pid:101},{jobId:'two',pid:102}]};

    test('only a complete identity inspection can establish all recorded jobs are offline',t=>{
      const root=fs.mkdtempSync(path.join(os.tmpdir(),'nora-inspection-'));
      t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
      const script=path.join(root,'operation_control.py');fs.writeFileSync(script,'# fixture');
      const run=()=>({status:0,stdout:JSON.stringify({schema:'nora-executor-inspection/1',jobs:
        session.jobs.map(job=>({operationId:'op',jobId:job.jobId,state:'offline'}))})});
      assert.equal(inspectExecutors({sessions:[session],python:'/owned/python',script,run}).safe,true);
      const duplicate=()=>({status:0,stdout:JSON.stringify({schema:'nora-executor-inspection/1',jobs:
        [1,2].map(()=>({operationId:'op',jobId:'one',state:'offline'}))})});
      assert.equal(inspectExecutors({sessions:[session],python:'/owned/python',script,run:duplicate}).safe,false);
    });

    test('an inaccessible or still-present PID is preserved when no owned inspector is available',()=>{
      for(const run of [()=>({status:0,stdout:'101\n'}),()=>({status:1,stdout:'',error:new Error('denied')})])
        assert.equal(inspectExecutors({sessions:[session],platform:'darwin',run}).safe,false);
      assert.equal(inspectExecutors({sessions:[session],platform:'darwin',run:()=>({status:1,stdout:''})}).safe,true);
      assert.equal(inspectExecutors({sessions:[{operationId:'op',jobs:[{jobId:'gap'}]}],platform:'darwin',run:()=>({status:1,stdout:''})}).safe,false);
    });

    test('closed and failed-to-spawn actual jobs do not cause an orphan fence',()=>{
      assert.deepEqual(inspectExecutors({sessions:[{operationId:'op',jobs:[{jobId:'one',closedAt:'closed'},{jobId:'two',spawnFailedAt:'failed'}]}]}),{safe:true,jobs:[]});
    });

    test('an unreadable owner history releases the new lease and blocks mutation',async()=>{
      let released=0;
      const lock={acquire:async()=>({release:async()=>{released++;}}),probe:async()=>({errors:[{code:'malformed'}],sessions:[]})};
      await assert.rejects(acquireInspected({lock,directory:'/fixture',operationId:'op',ownerEpoch:2}),{code:'OPERATION_EXECUTOR_UNCONFIRMED'});
      assert.equal(released,1);
    });
});

// core_operation_policy.test.cjs
describe("core_operation_policy", () => {
    const test=require('node:test');
    const assert=require('node:assert/strict');
    const fs=require('node:fs');
    const os=require('node:os');
    const path=require('node:path');
    const {create}=require('../installer/desktop/operation-policy');
    const {createOperationController}=require('../installer/desktop/operation-state');
    const {createTestOperationLock}=require('./core_operation_test_lock.cjs');
    const {sourceCandidates}=require('../installer/desktop/release-sources');
    const id='22aa0935-996f-4f0d-bfbb-567502e850c5';
    function setup(t,overrides={}){
      const home=fs.mkdtempSync(path.join(os.tmpdir(),'nora-policy-'));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
      const events=[];const record={operationId:id,kind:'install',target:{request:{port:18999}}};
      const context={operationId:id,ownerEpoch:7,get snapshot(){return record;},get target(){return record.target;},check(){},stage:async()=>{},
        plan:async target=>{record.target=target;},journal:async reference=>{record.journalRefs=[reference];}};
      let runtime={effectState:'untouched',reason:'no_journal'};
      const options={home,hermesHome:path.join(home,'hermes'),installRoot:path.join(home,'tavern'),
        bridge:async(command)=>{events.push(command);return {effects:{effectState:'untouched'}};},
        inspectRuntime:()=>runtime,runRuntime:async()=>{events.push('recover-runtime');runtime={effectState:'restored'};},...overrides};
      const journal=path.join(home,'installer/operations',id,'first-install/transaction.json');
      return {home,events,record,context,options,policy:create(options),journal,setRuntime:next=>{runtime=next;}};
    }







    test('a failure before any journal exists stays untouched without executing recovery',async t=>{
      const f=setup(t);
      assert.equal((await f.policy.observe(f.record)).effectState,'untouched');
      assert.equal((await f.policy.recover(f.context)).effectState,'untouched');
      assert.deepEqual(f.events,[]);
    });
    test('an already restored system transaction closes as rollback without repeating file recovery',async t=>{
      const f=setup(t,{systemEffects:async()=>({effectState:'restored',recoveryOutcome:'restored-and-verified',canRecover:false}),
        bridge:async command=>{throw new Error(`Verified automatic recovery must not repeat ${command}`);}});
      const journal=path.join(f.options.installRoot,'tavern-updates/transaction.json');
      fs.mkdirSync(path.dirname(journal),{recursive:true});fs.writeFileSync(journal,'fixture');
      const controller=createOperationController({directory:path.join(f.home,'installer'),lock:createTestOperationLock(),
        observeEffects:record=>f.policy.observe(record),recoverers:{update:context=>f.policy.recover(context)},
        projectResult:value=>value?.value??value});
      const result=await controller.start('update',{target:{request:{port:18999}},execute:async context=>{
        await context.effect('unknown');throw new Error('new program failed; Python already restored the original');
      }},'automatic-system-rollback');
      assert.equal(result.state,'rolled-back');assert.equal(result.effectState,'restored');
      assert.equal(result.recoveryOutcome,'restored-and-verified');assert.equal(result.verification,'confirmed');
      assert.equal(result.result.recoveryVerification,'confirmed');
      assert.deepEqual(f.events,[]);
    });
    test('whole-install recovery waits for the system writer before restoring the runtime',async t=>{
      const order=[];let runtime={effectState:'changed',reason:'committed'};
      const f=setup(t,{inspectRuntime:()=>runtime,bridge:async command=>{
        order.push(command);
        if(command==='operation-effects')return {effects:{effectState:'changed',canRecover:true}};
        if(command==='recover-install')return {firstInstallRecovered:true,recoveryVerification:'confirmed'};
        if(command==='recovery-stop')return {offline:true,running:false,gatewayRunning:false};
      },runRuntime:async()=>{order.push('runtime-closed');runtime={effectState:'restored'};}});
      fs.mkdirSync(path.dirname(f.journal),{recursive:true});fs.writeFileSync(f.journal,'fixture');
      const result=await f.policy.recover(f.context);
      assert.equal(result.verification,'confirmed');
      assert.deepEqual(order,['operation-effects','recover-install','recovery-stop','runtime-closed']);
    });
    test('whole-install recovery reports the final absent runtime rather than the intermediate installed core',async t=>{
      let runtime={effectState:'changed',reason:'committed'};
      const f=setup(t,{inspectRuntime:()=>runtime,bridge:async command=>{
        if(command==='operation-effects')return {effects:{effectState:'changed',canRecover:true}};
        if(command==='recover-install')return {firstInstallRecovered:true,recoveryVerification:'confirmed',
          hermesInstalled:true,noraInstalled:true,installed:true,systemReady:true,setupCompleted:true,
          running:false,gatewayRunning:false,clawchatConnected:false};
        if(command==='recovery-stop')return {offline:true,running:false,gatewayRunning:false};
        throw new Error(`The absent Python runtime cannot execute ${command}`);
      },runRuntime:async()=>{runtime={effectState:'restored',reason:'previous-absent'};}});
      fs.mkdirSync(path.dirname(f.journal),{recursive:true});fs.writeFileSync(f.journal,'fixture');
      const result=await f.policy.recover(f.context);
      assert.equal(result.verification,'confirmed');
      assert.equal(result.value.firstInstallRecovered,true);
      for(const key of ['installed','hermesInstalled','noraInstalled','systemReady','setupCompleted','running','gatewayRunning','clawchatConnected'])
        assert.equal(result.value[key],false,key);
    });
    test('whole recovery rechecks the restored core and restores only the original recorded service',async t=>{
      let runtime={effectState:'changed'},running=false;
      const calls=[];
      const f=setup(t,{inspectRuntime:()=>runtime,bridge:async(command,options)=>{
        calls.push([command,options]);
        if(command==='operation-effects')return {effects:{effectState:'changed',canRecover:true}};
        const state={installed:true,hermesInstalled:true,noraInstalled:true,systemReady:true,setupCompleted:true,
          version:'2.4.2',running,gatewayRunning:false,clawchatConnected:false};
        if(command==='recover-install')return {...state,running:true,firstInstallRecovered:true,recoveryVerification:'confirmed'};
        if(command==='recovery-stop')return {offline:true,running:false,gatewayRunning:false};
        if(command==='status')return state;
        if(command==='verify-current-update')return {...state,updateVerified:true};
        if(command==='start'){assert.equal(options.service,'tavern');running=true;return {...state,running};}
        throw new Error(`Unexpected command ${command}`);
      },runRuntime:async()=>{runtime={effectState:'restored'};}});
      fs.mkdirSync(f.options.hermesHome);fs.mkdirSync(path.dirname(f.journal),{recursive:true});fs.writeFileSync(f.journal,'fixture');
      const result=await f.policy.recover(f.context);
      assert.equal(result.verification,'confirmed');assert.equal(result.value.running,true);
      assert.equal(result.value.gatewayRunning,false);
      assert.deepEqual(calls.map(([command])=>command),['operation-effects','recover-install','recovery-stop','status','verify-current-update','start','status']);
      assert.equal(calls.find(([command])=>command==='verify-current-update')[1].version,'2.4.2');
    });
    test('failed final service restoration keeps a bounded recovery choice and never exchanges files again',async t=>{
      let runtime={effectState:'changed'},filesRestored=false,running=false,allowStart=false,runtimeRestores=0,systemRestores=0;
      const f=setup(t,{inspectRuntime:()=>runtime,bridge:async command=>{
        if(command==='operation-effects')return {effects:{effectState:filesRestored?'restored':'changed',canRecover:!filesRestored}};
        const state={installed:true,hermesInstalled:true,noraInstalled:true,systemReady:true,setupCompleted:true,
          version:'2.4.2',running,gatewayRunning:false,clawchatConnected:false};
        if(command==='recover-install'){systemRestores++;filesRestored=true;
          return {...state,running:true,firstInstallRecovered:true,recoveryVerification:'confirmed'};}
        if(command==='recovery-stop')return {offline:true,running:false,gatewayRunning:false};
        if(command==='status')return state;
        if(command==='verify-current-update')return {...state,updateVerified:true};
        if(command==='start'){if(!allowStart)throw Object.assign(new Error('old service failed to start'),{code:'PROCESS_START_FAILED'});
          running=true;return {...state,running};}
        throw new Error(`Unexpected command ${command}`);
      },runRuntime:async()=>{runtimeRestores++;runtime={effectState:'restored'};}});
      fs.mkdirSync(f.options.hermesHome);fs.mkdirSync(path.dirname(f.journal),{recursive:true});fs.writeFileSync(f.journal,'fixture');
      const first=await f.policy.recover(f.context);
      assert.equal(first.verification,'failed');assert.equal(first.filesRestored,true);assert.equal(first.value.running,false);
      assert.equal(first.secondaryErrors[0].error.code,'PROCESS_START_FAILED');
      f.record.result=first.value;f.record.recoveryOutcome='files-restored-start-failed';allowStart=true;
      const next=await f.policy.recover(f.context);
      assert.equal(next.verification,'confirmed');assert.equal(next.value.running,true);
      assert.equal(runtimeRestores,1);assert.equal(systemRestores,1);
    });
    test('an incomplete final status is never replaced with the earlier healthy status',async t=>{
      let runtime={effectState:'changed'};
      const f=setup(t,{inspectRuntime:()=>runtime,bridge:async command=>{
        if(command==='operation-effects')return {effects:{effectState:'changed',canRecover:true}};
        if(command==='recover-install')return {firstInstallRecovered:true,recoveryVerification:'confirmed',
          version:'2.4.2',running:true,gatewayRunning:false,clawchatConnected:false,hermesInstalled:true};
        if(command==='recovery-stop')return {offline:true,running:false,gatewayRunning:false};
        if(command==='status')return {running:false};
        throw new Error(`Unconfirmed status must not execute ${command}`);
      },runRuntime:async()=>{runtime={effectState:'restored'};}});
      fs.mkdirSync(f.options.hermesHome);fs.mkdirSync(path.dirname(f.journal),{recursive:true});fs.writeFileSync(f.journal,'fixture');
      const result=await f.policy.recover(f.context);
      assert.equal(result.verification,'failed');assert.equal(result.filesRestored,true);
      assert.equal(result.value.hermesInstalled,undefined);assert.equal(result.value.running,undefined);
      assert.equal(result.value.recoveryServiceState.running,true);
    });
    test('an exit result without actual stop proof never allows runtime rollback',async t=>{
      let restored=false;
      const f=setup(t,{inspectRuntime:()=>({effectState:'changed'}),bridge:async()=>({running:false}),runRuntime:async()=>{restored=true;}});
      await assert.rejects(f.policy.recover(f.context),{code:'VERIFICATION_FAILED'});
      assert.equal(restored,false);
    });
    test('unknown configuration effects block mutation and cannot reset retries',async t=>{
      let writes=0;
      const f=setup(t,{bridge:async()=>({effects:{effectState:'unknown',canRecover:false}}),
        runRuntime:async()=>{writes++;},checkConditions:async()=>({eligible:true,facts:{network:true}})});
      fs.mkdirSync(path.dirname(f.journal),{recursive:true});fs.writeFileSync(f.journal,'fixture');
      assert.equal((await f.policy.observe(f.record)).canRecover,false);
      await assert.rejects(f.policy.recover(f.context),{code:'UPDATE_RECOVERY_REQUIRED'});
      assert.equal((await f.policy.recheck(f.record)).changed,false);
      assert.equal(writes,0);
    });
    test('a first healthy measurement without a failure-bound baseline cannot grant attempts',async t=>{
      const f=setup(t,{checkConditions:async()=>({eligible:true,facts:{release:true,directory:[1,2]}})});
      const first=await f.policy.recheck(f.record);assert.equal(first.changed,false);
      assert.equal(first.baseline,undefined);
      assert.equal((await f.policy.recheck(f.record)).changed,false);
    });

    function capturedMetadataRoutes(captured){
      const routes=new Map(),api='https://api.github.com/repos/LoveMaker-art/noras-tavern/releases';
      const add=(canonical,name=null)=>{
        for(const source of sourceCandidates(canonical)){
          assert.ok(!routes.has(source.url)||routes.get(source.url).canonical===canonical,'Captured route must have one logical identity');
          routes.set(source.url,{canonical,name});
        }
      };
      add(api+'/latest');add(api+'/tags/'+encodeURIComponent(captured.release.tag_name));
      for(const asset of captured.release.assets){
        if(!Object.hasOwn(captured.files,asset.name))continue;
        const canonical=`https://github.com/LoveMaker-art/noras-tavern/releases/download/${encodeURIComponent(captured.release.tag_name)}/${asset.name}`;
        assert.equal(asset.browser_download_url,canonical);add(canonical,asset.name);
      }
      return routes;
    }
    function capturedMetadataResponse(captured,routes,input,overrides={}){
      const url=String(input),route=routes.get(url);assert.ok(route,`Only captured metadata at an exact configured source can be read: ${url}`);
      const body=route.name?(Object.hasOwn(overrides,route.name)?overrides[route.name]:captured.files[route.name]):JSON.stringify(captured.release);
      assert.equal(typeof body,'string');
      const response=new Response(body,{headers:{'Content-Type':'application/json'}});Object.defineProperty(response,'url',{value:url});return response;
    }
    function capturedInstallPolicy(t,{tag}={}){
      const captured=JSON.parse(require('node:zlib').brotliDecompressSync(fs.readFileSync(path.join(__dirname,'fixtures/published-v2.4.4/metadata.json.br'))));
      const home=fs.mkdtempSync(path.join(os.tmpdir(),'nora-install-recheck-'));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
      const directory=path.join(home,'installer');fs.mkdirSync(directory);
      const requests=[],routes=capturedMetadataRoutes(captured);
      const networkFetch=async url=>{
        requests.push(String(url));return capturedMetadataResponse(captured,routes,url);
      };
      const policyOptions={home,hermesHome:path.join(home,'hermes'),installRoot:path.join(home,'tavern'),
        bridge:async()=>{throw new Error('Untouched selection must not call the system writer');},
        runRuntime:async()=>{throw new Error('Rechecking metadata must not move runtime files');},
        networkFetch,launcherVersion:'2.1.1',platform:'win32',arch:'x64'};
      let policy=create(policyOptions),failedSelection=true,runs=0,failAfterSelection=false;
      const options={directory,lock:createTestOperationLock(),captureConditions:(record,context)=>policy.initialConditions(record,context),
        identifyFailureCondition:(error,record)=>policy.identifyFailureCondition(error,record),observeEffects:record=>policy.observe(record),
        recheckers:{install:(record,context)=>policy.recheck(record,context)},executors:{install:async context=>{
          runs++;
          if(failedSelection||failAfterSelection)throw new Error('完整系统与固定发布清单校验信息不符。');
          const operationDirectory=path.join(directory,'operations',context.operationId);
          const releases=require('../installer/desktop/releases');
          const plan=await releases.selectPlan({fetcher:networkFetch,launcherVersion:'2.1.1',platform:'win32',arch:'x64',mode:'install',tag});
          await context.plan({...context.target,releasePlan:releases.sealPlan(plan,{operationDirectory,assertOwner:()=>context.check(),launcherVersion:'2.1.1'})});
          return {verification:'confirmed'};
        }}};
      const target={request:{action:'install',...(tag?{tag}:{})}};
      return {home,directory,requests,routes,captured,options,target,policyOptions,reopen:()=>createOperationController(options),
        replaceLauncher:()=>{failedSelection=false;policy=create(policyOptions);},failAgain:()=>{failAfterSelection=true;},runs:()=>runs};
    }

    test('captured selection metadata uses exact configured routes and refuses foreign project, tag and query identities',async t=>{
      const f=capturedInstallPolicy(t),name='win32-x64-release-manifest.json';
      const canonical=`https://github.com/LoveMaker-art/noras-tavern/releases/download/v2.4.4/${name}`;
      const sources=sourceCandidates(canonical),primary=sources[0];assert.equal(primary.provider,'jihulab');
      for(const source of sources){
        const response=await f.policyOptions.networkFetch(source.url);
        assert.equal(response.url,source.url);assert.equal(await response.text(),f.captured.files[name]);
      }
      const project=/\/projects\/([0-9]+)\//.exec(new URL(primary.url).pathname);assert.ok(project);
      const foreign=primary.url.replace(`/projects/${project[1]}/`,`/projects/${project[1]==='1'?'2':'1'}/`);
      for(const url of [foreign,primary.url.replace('/v2.4.4/','/v2.4.5/'),primary.url+'?external=1',
        primary.url+'#external',primary.url.replace('jihulab.com','untrusted.example'),canonical.replace('/v2.4.4/','/v2.4.5/')])
        await assert.rejects(f.policyOptions.networkFetch(url),/Only captured metadata at an exact configured source/);
    });

    test('a fixed system descriptor read may prove network recovery before the launcher minimum handoff without authorizing installation',async t=>{
      const releases=require('../installer/desktop/releases');
      const captured=JSON.parse(require('node:zlib').brotliDecompressSync(fs.readFileSync(path.join(__dirname,'fixtures/published-v2.4.4/metadata.json.br'))));
      const descriptor=JSON.parse(captured.files['nora-system-win32-x64.json']);
      descriptor.minimumLauncherVersion='2.1.2';
      const url=releases.assetUrl(captured.release,'nora-system-win32-x64.json'),resource={url,routeHash:'a'.repeat(64),expectedSystemVersion:captured.release.tag_name};
      const routes=capturedMetadataRoutes(captured),descriptorSources=sourceCandidates(url);
      let current=descriptor,requests=0;
      const f=setup(t,{launcherVersion:'2.1.1',platform:'win32',arch:'x64',networkFetch:async read=>{
        assert.ok(descriptorSources.some(source=>source.url===String(read)),'Recheck may read only the fixed descriptor');requests++;
        return capturedMetadataResponse(captured,routes,read,{'nora-system-win32-x64.json':JSON.stringify(current)});
      }});
      Object.assign(f.record,{state:'failed',stageId:'downloading',effectState:'untouched',recoveryOutcome:'not-required',target:{request:{tag:captured.release.tag_name}}});
      f.record.conditionBaseline=await f.policy.initialConditions(f.record);
      f.record.conditionFingerprint=f.record.conditionBaseline.fingerprint;
      const condition={kind:'release-metadata',resource,retryAt:null};
      f.record.primaryFailure={code:'ETIMEDOUT',conditionTarget:condition};
      const proved=await f.policy.recheck(f.record);
      assert.equal(proved.changed,true);assert.equal(proved.baseline.facts.networkReads.length,1);
      assert.equal(proved.baseline.facts.installSelections,undefined);
      assert.throws(()=>releases.validateSystem(descriptor,null,'win32','x64','2.1.1'),/2\.1\.2/);
      await assert.rejects(releases.selectPlan({selectedRelease:captured.release,mode:'install',launcherVersion:'2.1.1',platform:'win32',arch:'x64',
        fetcher:async read=>capturedMetadataResponse(captured,routes,read,{'nora-system-win32-x64.json':JSON.stringify(descriptor)})}),/2\.1\.2/);
      f.record.conditionBaseline=proved.baseline;f.record.conditionFingerprint=proved.fingerprint;
      assert.equal((await f.policy.recheck(f.record)).changed,false);assert.equal(requests,1);
      for(const malformed of [
        {...descriptor,version:'2.4.3'}, {...descriptor,platform:'darwin'}, {...descriptor,candidate:true},
        {...descriptor,minimumLauncherVersion:'invalid'}, {...descriptor,files:{}},
      ]){
        current=malformed;f.record.conditionBaseline=await f.policy.initialConditions(f.record);
        assert.equal((await f.policy.recheck(f.record)).changed,false);
      }
      current=descriptor;f.record.conditionBaseline=await f.policy.initialConditions(f.record);
      for(const invalid of [
        {...resource,expectedSystemVersion:'v2.4.3'}, {...resource,expectedVersion:'2.1.1'},
        {...resource,url:url.replace('win32-x64','darwin-arm64')}, {...resource,url:url.replace('nora-system','nora-launcher')},
      ])assert.equal((await f.policy.recheck(f.record,{conditionTarget:{...condition,resource:invalid}})).changed,false);
      assert.equal((await f.policy.recheck(f.record,{conditionTarget:{...condition,resource:{url,routeHash:resource.routeHash,expectedVersion:'2.1.1'}}})).changed,false,
        'legacy proof must retain its original launcher minimum gate');
      current={...descriptor,minimumLauncherVersion:'2.1.1'};
      assert.equal((await f.policy.recheck(f.record,{conditionTarget:{...condition,resource:{url,routeHash:resource.routeHash,expectedVersion:'2.1.1'}}})).changed,true,
        'legacy proofs remain readable under their original launcher minimum');
    });

    test('independent updater metadata recovery uses actual executor capabilities rather than an APP version',async t=>{
      const releases=require('../installer/desktop/releases');
      const captured=JSON.parse(require('node:zlib').brotliDecompressSync(fs.readFileSync(path.join(__dirname,'fixtures/published-v2.4.4/metadata.json.br'))));
      const descriptor=JSON.parse(captured.files['nora-system-win32-x64.json']);
      descriptor.minimumLauncherVersion='99.0.0';descriptor.updaterCapabilities={...releases.UPDATER_CAPABILITIES};
      const url=releases.assetUrl(captured.release,'nora-system-win32-x64.json'),routes=capturedMetadataRoutes(captured);
      let current=descriptor;
      const f=setup(t,{client:'updater',updaterCapabilities:releases.UPDATER_CAPABILITIES,launcherVersion:undefined,
        platform:'win32',arch:'x64',networkFetch:async read=>capturedMetadataResponse(captured,routes,read,{'nora-system-win32-x64.json':JSON.stringify(current)})});
      Object.assign(f.record,{state:'failed',stageId:'downloading',effectState:'untouched',recoveryOutcome:'not-required',target:{request:{tag:captured.release.tag_name}}});
      f.record.primaryFailure={code:'ETIMEDOUT',conditionTarget:{kind:'release-metadata',retryAt:null,
        resource:{url,routeHash:'a'.repeat(64),expectedVersion:'2.0.0'}}};
      f.record.conditionBaseline=await f.policy.initialConditions(f.record);
      assert.equal((await f.policy.recheck(f.record)).changed,true);
      current={...descriptor,updaterCapabilities:{...releases.UPDATER_CAPABILITIES,executorProtocol:'nora-operation-executor/2'}};
      f.record.conditionBaseline=await f.policy.initialConditions(f.record);
      assert.equal((await f.policy.recheck(f.record)).changed,false);
      current=descriptor;
      assert.equal((await create({...f.options,updaterCapabilities:undefined}).recheck(f.record)).changed,false);
    });

    test('official platform selection unblocks an untouched legacy first-install operation while preserving its identity and first failure',async t=>{
      const f=capturedInstallPolicy(t,{tag:'v2.4.4'}),controller=f.reopen();
      const first=await controller.start('install',{target:f.target},'legacy-install');
      const repeated=await controller.resume(first.operationId,{snapshotSequence:first.snapshotSequence});
      assert.equal(repeated.attempt,2);assert.deepEqual(repeated.allowedActions,['recheck','logs']);
      assert.equal(repeated.effectState,'untouched');assert.equal(repeated.target.releasePlan,undefined);
      f.replaceLauncher();f.requests.length=0;
      const checked=await f.reopen().recheck(repeated.operationId,{snapshotSequence:repeated.snapshotSequence});
      assert.equal(checked.operationId,repeated.operationId);assert.deepEqual(checked.primaryFailure,repeated.primaryFailure);
      assert.ok(checked.allowedActions.includes('retry'));
      const fixedQuery='https://api.github.com/repos/LoveMaker-art/noras-tavern/releases/tags/v2.4.4';
      assert.equal(f.requests[0],sourceCandidates(fixedQuery)[0].url);
      assert.ok(f.requests.includes(sourceCandidates(fixedQuery)[0].url));
      assert.ok(f.requests.every(url=>sourceCandidates(f.routes.get(url).canonical)[0].url===url),'Healthy configured primary must serve every captured selection read');
      assert.ok(f.requests.some(url=>url.endsWith('/win32-x64-release-manifest.json')));
      assert.equal(f.requests.some(url=>url.endsWith('/release-manifest.json')),false);
      const record=JSON.parse(fs.readFileSync(path.join(f.directory,'operations',first.operationId,'operation.json')));
      assert.equal(record.conditionBaseline.facts.installSelections.length,1);
      assert.equal(record.target.releasePlan,undefined,'Recheck must not overwrite or seal the old target');
      const succeeded=await f.reopen().resume(checked.operationId,{snapshotSequence:checked.snapshotSequence});
      assert.equal(succeeded.operationId,first.operationId);assert.equal(succeeded.state,'succeeded');
      assert.deepEqual(succeeded.primaryFailure,first.primaryFailure);
      assert.equal(succeeded.target.releasePlan.systemManifest.files['release-manifest.json'].asset,'win32-x64-release-manifest.json');
      assert.equal(f.runs(),3);
    });

    test('the same accepted platform selection cannot repeatedly renew retry allowance after reopening or changing launcher version',async t=>{
      const f=capturedInstallPolicy(t),controller=f.reopen();
      const first=await controller.start('install',{target:f.target},'legacy-repeat');
      const second=await controller.resume(first.operationId,{snapshotSequence:first.snapshotSequence});f.replaceLauncher();
      const checked=await f.reopen().recheck(second.operationId,{snapshotSequence:second.snapshotSequence});
      assert.ok(checked.allowedActions.includes('retry'));f.failAgain();
      const again=await f.reopen().resume(checked.operationId,{snapshotSequence:checked.snapshotSequence});
      const twice=await f.reopen().resume(again.operationId,{snapshotSequence:again.snapshotSequence});
      assert.deepEqual(twice.allowedActions,['recheck','logs']);
      const saved=fs.readFileSync(path.join(f.directory,'operations',first.operationId,'operation.json'));
      f.policyOptions.launcherVersion='2.1.2';f.replaceLauncher();
      const same=await f.reopen().recheck(twice.operationId,{snapshotSequence:twice.snapshotSequence});
      assert.deepEqual(same.allowedActions,['recheck','logs']);
      assert.deepEqual(fs.readFileSync(path.join(f.directory,'operations',first.operationId,'operation.json')),saved);
      await assert.rejects(f.reopen().resume(same.operationId,{snapshotSequence:same.snapshotSequence}),{code:'OPERATION_ACTION_UNAVAILABLE'});
    });

    test('first-install selection recheck refuses frozen plans, uncertain effects, journals, replacement jobs, and redirected operation directories',async t=>{
      for(const obstacle of ['releasePlan','changed','unknown','runtime-journal','first-journal','system-journal','replacement','symbolic-link','home-link','install-root-link','handoff','journal-ref','channel','platform','arch']){
        const f=capturedInstallPolicy(t),first=await f.reopen().start('install',{target:f.target},`blocked-${obstacle}`);
        f.replaceLauncher();
        const operationDirectory=path.join(f.directory,'operations',first.operationId),file=path.join(operationDirectory,'operation.json');
        const record=JSON.parse(fs.readFileSync(file));
        if(obstacle==='releasePlan'){record.target.releasePlan={schema:'nora-release-plan/1'};fs.writeFileSync(file,JSON.stringify(record));}
        if(['changed','unknown'].includes(obstacle))f.policyOptions.inspectRuntime=()=>({effectState:obstacle,recoveryOutcome:'recovery-required',canRecover:false});
        if(obstacle==='handoff')record.handoffRef='/unowned/launcher-job';
        if(obstacle==='journal-ref')record.journalRefs=['runtime-bootstrap.json'];
        if(['channel','platform','arch'].includes(obstacle))record.target.request[obstacle]='another-target';
        if(obstacle==='runtime-journal')fs.writeFileSync(path.join(operationDirectory,'runtime-bootstrap.json'),'{}');
        if(obstacle==='first-journal'){fs.mkdirSync(path.join(operationDirectory,'first-install'));fs.writeFileSync(path.join(operationDirectory,'first-install/transaction.json'),'{}');}
        if(obstacle==='system-journal'){fs.mkdirSync(path.join(f.home,'tavern/tavern-updates'),{recursive:true});fs.writeFileSync(path.join(f.home,'tavern/tavern-updates/transaction.json'),'{}');}
        if(obstacle==='replacement'){fs.mkdirSync(path.join(f.home,'installer/launcher-update/job-pending'),{recursive:true});}
        if(obstacle==='symbolic-link'){
          fs.mkdirSync(path.join(f.home,'other-operation'));fs.symlinkSync(path.join(f.home,'other-operation'),path.join(operationDirectory,'release-plan'),'dir');
        }
        if(obstacle==='home-link'){const linked=f.home+'-link';fs.symlinkSync(f.home,linked,'dir');t.after(()=>fs.unlinkSync(linked));f.policyOptions.home=linked;}
        if(obstacle==='install-root-link')fs.symlinkSync(f.home,path.join(f.home,'tavern'),'dir');
        const policy=create(f.policyOptions);f.requests.length=0;
        const proof=await policy.recheck(record);
        assert.equal(proof.changed,false,obstacle);assert.deepEqual(f.requests,[],obstacle);
      }
    });

    test('accepted first-install selection proofs are bounded and an exhausted or invalid proof history cannot grant attempts',async t=>{
      for(const count of [8,9]){
        const f=capturedInstallPolicy(t),first=await f.reopen().start('install',{target:f.target},`bounded-${count}`);f.replaceLauncher();
        const file=path.join(f.directory,'operations',first.operationId,'operation.json'),record=JSON.parse(fs.readFileSync(file));
        record.attempt=2;record.conditionBaseline.facts.installSelections=Array.from({length:count},(_,index)=>({
          identity:require('node:crypto').createHash('sha256').update(`accepted-old-${index}`).digest('hex'),verified:true}));
        record.conditionBaseline.fingerprint=require('node:crypto').createHash('sha256').update(JSON.stringify(record.conditionBaseline.facts)).digest('hex');
        record.conditionFingerprint=record.conditionBaseline.fingerprint;fs.writeFileSync(file,JSON.stringify(record));
        const before=fs.readFileSync(file);f.requests.length=0;
        const checked=await f.reopen().recheck(first.operationId,{snapshotSequence:first.snapshotSequence});
        assert.deepEqual(checked.allowedActions,['recheck','logs']);assert.deepEqual(f.requests,[]);
        assert.deepEqual(fs.readFileSync(file),before);assert.equal(f.runs(),1);
      }
    });

    test('first-install verification cannot grant attempts when a journal appears during the metadata read or the writer lease is lost',async t=>{
      for(const interruption of ['journal','lease']){
        const f=capturedInstallPolicy(t),first=await f.reopen().start('install',{target:f.target},`mid-read-${interruption}`);f.replaceLauncher();
        const file=path.join(f.directory,'operations',first.operationId,'operation.json'),record=JSON.parse(fs.readFileSync(file));
        const fetch=f.policyOptions.networkFetch;let lost=false;
        f.policyOptions.networkFetch=async(...args)=>{
          const result=await fetch(...args);
          if(interruption==='journal')fs.mkdirSync(path.join(path.dirname(file),'first-install'),{recursive:true});
          else lost=true;
          return result;
        };
        const proof=await create(f.policyOptions).recheck(record,{lease:{assertActive(){if(lost)throw Object.assign(new Error('lost writer'),{code:'LOCK_GUARD_LOST'});}}});
        assert.equal(proof.changed,false);assert.equal(record.conditionBaseline.facts.installSelections,undefined);
      }
    });

    test('failed official platform metadata verification preserves the blocked operation without granting attempts',async t=>{
      const f=capturedInstallPolicy(t),first=await f.reopen().start('install',{target:f.target},'invalid-official');
      const twice=await f.reopen().resume(first.operationId,{snapshotSequence:first.snapshotSequence});f.replaceLauncher();
      const fetch=f.policyOptions.networkFetch;let malformedReads=0;
      f.policyOptions.networkFetch=async(...args)=>{
        const response=await fetch(...args);
        if(!String(args[0]).endsWith('/win32-x64-release-manifest.json'))return response;
        malformedReads++;const malformed=new Response((await response.text())+' ',{headers:{'Content-Type':'application/json'}});
        Object.defineProperty(malformed,'url',{value:response.url});return malformed;
      };
      f.options.recheckers.install=(record,context)=>create(f.policyOptions).recheck(record,context);
      const file=path.join(f.directory,'operations',first.operationId,'operation.json'),before=fs.readFileSync(file);
      const checked=await f.reopen().recheck(twice.operationId,{snapshotSequence:twice.snapshotSequence});
      assert.deepEqual(checked.allowedActions,['recheck','logs']);assert.deepEqual(fs.readFileSync(file),before);
      assert.equal(malformedReads,1,'The fixed platform bytes must actually reach SHA/size rejection');
    });

    test('directory repair preserves consumed first-install selection identities, including an exhausted eight-entry history',async t=>{
      for(const count of [1,8]){
        const f=capturedInstallPolicy(t),first=await f.reopen().start('install',{target:f.target},`directory-history-${count}`);
        const record=JSON.parse(fs.readFileSync(path.join(f.directory,'operations',first.operationId,'operation.json')));
        const hash=facts=>require('node:crypto').createHash('sha256').update(JSON.stringify(facts)).digest('hex');
        record.conditionBaseline.facts.directories[0].writable=false;
        record.conditionBaseline.fingerprint=hash(record.conditionBaseline.facts);record.conditionFingerprint=record.conditionBaseline.fingerprint;
        const policy=create(f.policyOptions),selected=await policy.recheck(record);assert.equal(selected.changed,true);
        for(let index=1;index<count;index++)selected.baseline.facts.installSelections.push({identity:hash({accepted:index}),verified:true});
        selected.baseline.fingerprint=hash(selected.baseline.facts);record.conditionBaseline=selected.baseline;
        record.conditionFingerprint=selected.baseline.fingerprint;record.currentFailure={conditionTarget:{kind:'directory-write',directory:'noraHome'}};
        const conditions=JSON.parse(JSON.stringify(record.conditionBaseline.facts));delete conditions.installSelections;conditions.directories[0].writable=true;
        const directoryPolicy=create({...f.policyOptions,networkFetch:async()=>{throw Object.assign(new Error('temporarily offline'),{code:'ENOTFOUND'});},
          checkConditions:()=>({schema:'nora-operation-conditions/1',facts:conditions,fingerprint:hash(conditions)})});
        const repaired=await directoryPolicy.recheck(record);assert.equal(repaired.changed,true);
        assert.deepEqual(repaired.baseline.facts.installSelections,selected.baseline.facts.installSelections);
        record.conditionBaseline=repaired.baseline;record.conditionFingerprint=repaired.fingerprint;
        const repeated=await policy.recheck(record);assert.equal(repeated.changed,false);
      }
    });

    test('historical recovery is an explicit sealed choice and requires positive stop proof before a file writer',async t=>{
      const legacy={kind:'legacy',canRecover:true,journalDigest:'a'.repeat(64),journalReference:'/fixture/journal',
        restoreVersion:'2.4.2',dataPolicy:'restore-backup-preserve-current'};
      const order=[];
      const f=setup(t,{inspectLegacy:()=>legacy,bridge:async command=>{
        order.push(command);return {offline:true,running:false,gatewayRunning:false};
      },runLegacy:async(context,request)=>{
        order.push('restore-files');assert.equal(request.journalDigest,legacy.journalDigest);
        assert.deepEqual(request.offlineProof,{operationId:id,ownerEpoch:7,offline:true,running:false,gatewayRunning:false});
        return {legacyFilesRestored:true,effectState:'restored',recoveryVerification:'files-only',restoreVersion:'2.4.2'};
      }});
      await assert.rejects(f.policy.recover(f.context,{error:new Error('update failed')}),{code:'UPDATE_RECOVERY_REQUIRED'});
      assert.deepEqual(order,[]);
      const result=await f.policy.recover(f.context);
      assert.deepEqual(order,['recovery-stop','restore-files']);
      assert.equal(result.verification,'failed');assert.equal(result.filesRestored,true);
      assert.equal(result.value.originalServiceState,'unrecorded');assert.equal(f.record.target.legacyRecovery.journalDigest,legacy.journalDigest);
    });

    test('a changed legacy journal or unconfirmed service stop cannot move either tree',async t=>{
      let restored=false;
      const legacy={canRecover:true,journalDigest:'a'.repeat(64),journalReference:'/fixture/journal'};
      const f=setup(t,{inspectLegacy:()=>legacy,bridge:async()=>({running:false}),runLegacy:async()=>{restored=true;}});
      f.record.target.legacyRecovery={journalDigest:'b'.repeat(64)};
      await assert.rejects(f.policy.recover(f.context),{code:'CONDITIONS_CHANGED'});
      delete f.record.target.legacyRecovery;
      await assert.rejects(f.policy.recover(f.context),{code:'VERIFICATION_FAILED'});
      assert.equal(restored,false);
    });

    test('a restored historical version starts only after actual fixed-version acceptance and never restores files twice',async t=>{
      const calls=[];
      const f=setup(t,{inspectLegacy:()=>null,bridge:async(command,options)=>{
        calls.push([command,options]);return command==='start'?{running:true,systemReady:true,version:'2.4.2'}:
          {updateVerified:true,systemReady:true,version:'2.4.2'};
      },runLegacy:async()=>{throw new Error('must not restore twice');}});
      f.record.kind='recover';f.record.result={legacyFilesRestored:true,restoreVersion:'2.4.2',port:18999};
      const result=await f.policy.recover(f.context);
      assert.equal(result.verification,'confirmed');assert.equal(result.value.legacyServicesVerified,true);
      assert.deepEqual(calls.map(call=>call[0]),['verify-current-update','start']);
      assert.equal(calls[0][1].version,'2.4.2');assert.equal(calls[1][1].service,'tavern');
    });

    test('an APP handoff without a trusted inspector is unknown and blocks system recovery',async t=>{
      const f=setup(t);f.record.kind='update';f.record.handoffRef='/unconfirmed/app-job';
      assert.equal((await f.policy.observe(f.record)).effectState,'unknown');
      await assert.rejects(f.policy.recover(f.context),{code:'LAUNCHER_RECOVERY_REQUIRED'});
      assert.deepEqual(f.events,[]);
    });

    test('a restored runtime with failed probe remains pending until the real recovery executor verifies it',async t=>{
      let runtime={effectState:'restored',recoveryOutcome:'recovery-required',canRecover:true,reason:'runtime-verification-required'};
      const calls=[];
      const f=setup(t,{inspectRuntime:()=>runtime,bridge:async command=>{
        calls.push(command);return {offline:true,running:false,gatewayRunning:false};
      },runRuntime:async()=>{calls.push('runtime-probe');runtime={effectState:'restored',recoveryOutcome:'restored'};},
        checkConditions:async()=>{throw new Error('network checks cannot clear pending runtime acceptance');}});
      const facts=await f.policy.observe(f.record);
      assert.equal(facts.recoveryOutcome,'recovery-required');assert.equal(facts.canRecover,true);
      assert.equal((await f.policy.recheck(f.record)).changed,false);
      const recovered=await f.policy.recover(f.context);
      assert.equal(recovered.verification,'confirmed');assert.deepEqual(calls,['recovery-stop','runtime-probe']);
    });

    test('a recovery process exit without confirmation of the restored runtime cannot complete recovery',async t=>{
      const runtime={effectState:'restored',recoveryOutcome:'recovery-required',canRecover:true};
      const f=setup(t,{inspectRuntime:()=>runtime,bridge:async()=>({offline:true,running:false,gatewayRunning:false}),runRuntime:async()=>{}});
      await assert.rejects(f.policy.recover(f.context),{code:'UPDATE_RECOVERY_REQUIRED'});
    });

    test('an unconfirmed model deletion must not become untouched just because it is not an installer transaction',async t=>{
     const f=setup(t);
     Object.assign(f.record,{kind:'model',target:{request:{mode:'configure',action:'delete'}},
       effectState:'unknown',verification:'unconfirmed',recoveryOutcome:'recovery-required'});
     let observed=await f.policy.observe(f.record);
     assert.equal(observed.effectState,'unknown');assert.equal(observed.recoveryOutcome,'recovery-required');
     assert.equal(observed.canRecover,false);
     Object.assign(f.record,{effectState:'restored',verification:'confirmed',recoveryOutcome:'restored-and-verified'});
     observed=await f.policy.observe(f.record);
     assert.equal(observed.effectState,'restored');assert.equal(observed.recoveryOutcome,'restored-and-verified');
    });

    test('automatic core failure closes verified restored files without replaying startup',async t=>{
      const calls=[];
      const f=setup(t,{systemEffects:async()=>({effectState:'restored',recoveryOutcome:'files-restored-start-failed',
        status:'restored',operationId:id,canRecover:false}),
        bridge:async command=>{calls.push(command);throw Error('Unexpected replay of '+command);}});
      const journal=path.join(f.options.installRoot,'tavern-updates/transaction.json');
      fs.mkdirSync(path.dirname(journal),{recursive:true});
      fs.writeFileSync(journal,'fixture');
      f.record.kind='update';
      const result=await f.policy.recover(f.context,{error:Error('core startup failed')});
      assert.equal(result.filesRestored,true);
      assert.equal(result.verification,'failed');
      assert.equal(result.value.recoveryVerification,'files-only');
      assert.deepEqual(calls,[]);
    });

    test('rechecking an interrupted core task accepts only its own restored program proof',async t=>{
      let programOwner=null;
      const f=setup(t,{systemEffects:async()=>({effectState:'restored',recoveryOutcome:'files-restored-start-failed',
        status:'restored',operationId:programOwner,canRecover:false})});
      const directory=path.join(f.home,'installer');
      const options={directory,lock:createTestOperationLock(),observeEffects:f.policy.observe,
        recheckers:{update:f.policy.recheck},recoverers:{update:f.policy.recover}};
      const controller=createOperationController(options);
      const operation=await controller.start('update',{target:{request:{action:'update'}},
        execute:async()=>({verification:'confirmed'})},'interrupted-after-files');
      const file=path.join(directory,'operations',operation.operationId,'operation.json');
      const persisted=JSON.parse(fs.readFileSync(file,'utf8'));
      fs.writeFileSync(file,JSON.stringify({...persisted,state:'recovering',effectState:'changed',verification:'unconfirmed'}));
      const reopened=createOperationController(options);
      assert.equal((await reopened.recheck(operation.operationId)).state,'recovering');
      programOwner=operation.operationId;
      const settled=await reopened.recheck(operation.operationId);
      assert.equal(settled.state,'rolled-back');
      assert.equal(settled.recoveryOutcome,'files-restored-start-failed');
      assert.equal(settled.currentFailure,null);
      assert.equal((await reopened.start('start',{execute:async()=>({verification:'confirmed'})},'start-after-crash')).state,'succeeded');
    });

    test('a restored core never restarts or finalizes before its runtime recovery is verified',async t=>{
      const calls=[];
      const f=setup(t,{systemEffects:async()=>({effectState:'restored',recoveryOutcome:'files-restored-start-failed',
        status:'restored',operationId:id,canRecover:false}),
        inspectRuntime:()=>({effectState:'restored',recoveryOutcome:'recovery-required',partialOrigin:true}),
        bridge:async command=>{calls.push(command);throw Error('Unexpected '+command);},
        runRuntime:async()=>{calls.push('runtime');throw Error('runtime remains unconfirmed');}});
      const journal=path.join(f.options.installRoot,'tavern-updates/transaction.json');
      fs.mkdirSync(path.dirname(journal),{recursive:true});
      fs.writeFileSync(journal,'fixture');
      f.record.kind='update';
      await assert.rejects(f.policy.recover(f.context,{error:Error('core startup failed')}),/runtime remains unconfirmed/);
      assert.deepEqual(calls,['runtime']);
    });
});

// core_updater_policy.test.cjs
describe("core_updater_policy", () => {
    const test=require('node:test');
    const assert=require('node:assert/strict');
    const fs=require('node:fs');
    const os=require('node:os');
    const path=require('node:path');
    const {create}=require('../installer/desktop/updater-policy');
    const {createOperationController}=require('../installer/desktop/operation-state');
    const {createTestOperationLock}=require('./core_operation_test_lock.cjs');

    function fixture(t){
      const home=fs.mkdtempSync(path.join(os.tmpdir(),'nora-standalone-policy-'));
      t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
      let effects={effectState:'untouched',recoveryOutcome:'not-required',reason:'no_journal'},recovered=0;
      const current={standalone:true,systemReady:true,version:'2.4.2',commit:'a'.repeat(40),running:true,
        gatewayManaged:false,gatewayRunning:null,noraHome:home,hermesHome:home,installRoot:home};
      const bridge=async(command,options)=>{
        if(command==='operation-effects')return {effects};
        if(command==='status')return {...current};
        if(command==='recover-update'){
          recovered++;effects={effectState:'restored',recoveryOutcome:'restored-and-verified',canRecover:false,
            operationId:options.operationId,status:'restored'};
          return {...current,updateRecovered:true,recoveryVerification:'confirmed'};
        }
        throw Error('Unexpected standalone command '+command);
      };
      const policy=create({home,hermesHome:home,installRoot:home,bridge});
      return {home,policy,current,setEffects:value=>{effects=value;},recovered:()=>recovered};
    }

    test('standalone policy accepts only the same operation committed proof and preserves unknown effects',async t=>{
      const f=fixture(t),operationId='a52065fa-dd93-4b01-8b11-cfe5c72c1400',record={operationId,kind:'update'};
      f.setEffects({effectState:'changed',recoveryOutcome:'not-required',canResume:true,status:'committed',operationId});
      assert.equal((await f.policy.observe(record)).canResume,true);
      f.setEffects({effectState:'changed',recoveryOutcome:'not-required',canResume:true,status:'committed',operationId:'other'});
      assert.equal((await f.policy.observe(record)).effectState,'unknown');
      f.setEffects({effectState:'unknown',recoveryOutcome:'recovery-required',canRecover:false});
      assert.equal((await f.policy.observe(record)).canRecover,false);
    });

    test('standalone controller closes failure recovery and admits the next operation using shared state',async t=>{
      const f=fixture(t),directory=path.join(f.home,'installer');
      const controller=createOperationController({directory,lock:createTestOperationLock(),
        observeEffects:f.policy.observe,recoverers:{update:f.policy.recover},
        prepareEffects:f.policy.prepareEffects,captureConditions:f.policy.initialConditions,
        identifyFailureCondition:f.policy.identifyFailureCondition,recheckers:{update:f.policy.recheck}});
      const first=await controller.start('update',{target:{request:{action:'update'}},execute:async context=>{
        f.setEffects({effectState:'changed',recoveryOutcome:'recovery-required',canRecover:true,
          operationId:context.operationId,status:'prepared'});
        await context.effect('changed');throw Error('synthetic replacement failed');
      }},'standalone-first');
      assert.equal(first.state,'rolled-back');assert.equal(first.verification,'confirmed');
      assert.equal(first.recoveryOutcome,'restored-and-verified');assert.equal((await controller.snapshot(first.operationId)).busy,false);assert.equal(f.recovered(),1);
      f.setEffects({effectState:'untouched',recoveryOutcome:'not-required',reason:'prior_transaction_verified'});
      const second=await controller.start('update',{target:{request:{action:'update'}},execute:async()=>({verification:'confirmed'})},'standalone-second');
      assert.equal(second.state,'succeeded');assert.equal((await controller.snapshot(second.operationId)).busy,false);
      assert.notEqual(second.operationId,first.operationId);
    });

    test('standalone policy does not accept restored file labels without actual runtime acceptance',async t=>{
      const f=fixture(t);f.current.systemReady=false;
      f.setEffects({effectState:'restored',recoveryOutcome:'restored-and-verified',canRecover:false});
      await assert.rejects(f.policy.recover({operationId:'a52065fa-dd93-4b01-8b11-cfe5c72c1400',
        snapshot:{kind:'update'},check(){},stage:async()=>{}}),/实际检查/);
    });

    test('standalone service failure closes old file recovery and only retries services on explicit request',async t=>{
      const f=fixture(t),directory=path.join(f.home,'installer');
      const controller=createOperationController({directory,lock:createTestOperationLock(),
        observeEffects:f.policy.observe,recoverers:{update:f.policy.recover}});
      const original=await controller.start('update',{target:{request:{action:'update'}},execute:async context=>{
        f.setEffects({effectState:'restored',recoveryOutcome:'files-restored-start-failed',canRecover:false,
          operationId:context.operationId,status:'restored'});
        await context.effect('changed');throw Error('service did not start after rollback');
      }},'standalone-service-failure');
      assert.equal(original.state,'rolled-back');
      assert.equal(original.recoveryOutcome,'files-restored-start-failed');
      assert.equal(f.recovered(),0);
      const restarted=await controller.recover(original.operationId);
      assert.equal(restarted.recoveryOutcome,'restored-and-verified');
      assert.equal(f.recovered(),1);
    });
});
