import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import childProcess from 'node:child_process';
import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {syncBuiltinESMExports} from 'node:module';
import lifecycle from './deployment/core_test_lifecycle.cjs';
import {command,githubProvider,sourceforgeProvider} from '../tooling/release/publication-providers.mjs';

test('a child ignoring SIGTERM is forcibly stopped at the bounded deadline',{timeout:10000},async t=>{
    const {captureChild,stopChild}=lifecycle,originalSpawn=childProcess.spawn;
    const args=['-e','process.on("SIGTERM",()=>{process.stderr.write("term ignored\\n")});setInterval(()=>{},10);process.send({ready:true,pid:process.pid,termHandlerInstalled:true});'];
    const child=originalSpawn(process.execPath,args,{stdio:['ignore','pipe','pipe','ipc']}),state=captureChild(child),signals=[];
    const kill=child.kill.bind(child);
    t.mock.method(child,'kill',signal=>{signals.push(signal);return kill(signal);});
    t.after(()=>stopChild(child,{graceMs:100,timeoutMs:5000}));
    const readyController=new AbortController(),readyTimer=setTimeout(()=>readyController.abort(new Error('Publication child readiness timed out')),5000);
    try{
        const [ready]=await Promise.race([once(child,'message',{signal:readyController.signal}),
            state.closed.then(()=>{throw new Error('Publication child closed before readiness: '+state.stderr);})]);
        assert.deepEqual(ready,{ready:true,pid:child.pid,termHandlerInstalled:true});assert.equal(state.didClose,false);
    }finally{clearTimeout(readyTimer);readyController.abort();}
    let spawned=0;
    const heldSpawn=t.mock.method(childProcess,'spawn',(program,actualArgs,options)=>{
        assert.equal(program,process.execPath);assert.deepEqual(actualArgs,args);assert.deepEqual(options.stdio,['ignore','pipe','pipe']);
        assert.equal(++spawned,1);return child;
    });
    const started=Date.now();
    try{
        syncBuiltinESMExports();
        await assert.rejects(command(process.execPath,args,{timeout:150,killGrace:100,capture:true,log:()=>{}}),/timeout/);
    }finally{heldSpawn.mock.restore();syncBuiltinESMExports();}
    assert.equal(childProcess.spawn,originalSpawn);assert.equal(spawned,1);
    assert.equal(state.didClose,true,'Command must settle after actual child close');
    assert.equal(signals[0],'SIGTERM');
    if(process.platform!=='win32'){
        assert.deepEqual(signals,['SIGTERM','SIGKILL']);assert.equal(state.result.signal,'SIGKILL');assert.match(state.stderr,/term ignored/);
    }else t.diagnostic('Windows SIGTERM terminates the native child; POSIX handler execution and force escalation are not Windows evidence.');
    assert.ok(Date.now()-started<1500,'Timeout did not enforce a hard process deadline');
    t.diagnostic(JSON.stringify({evidence:'ready-publication-command-deadline',pid:child.pid,readyAck:true,
        timeout:150,killGrace:100,signals,actualClose:state.didClose,...state.result}));
});
test('excess command output cannot be accepted even when the child exits successfully',async()=>{
    await assert.rejects(command(process.execPath,['-e','process.stdout.write("x".repeat(10000))'],
        {capture:true,maxOutput:100,log:()=>{}}),/output limit/);
});
function githubFixture(t,{draft=true,exists=true,populated=true}={}) {
    const repository='LoveMaker-art/noras-tavern',tag='v2.4.4',commit='a'.repeat(40);
    const object={phase:'asset',key:`releases/${tag}/one.zip`,size:3,sha256:'f'.repeat(64),file:'/sealed/one.zip'};
    const stateDir=fs.mkdtempSync(path.join(os.tmpdir(),'nora-publication-provider-'));
    t.after(()=>fs.rmSync(stateDir,{recursive:true,force:true}));
    const p={plan:{tag,commit,channel:'stable',body:'Authored notes.\n',objects:[object]},stateDir};
    const draftTag='untagged-1d64a7233db611c820cf';
    const expectedAsset={id:2,name:'one.zip',state:'uploaded',size:3,digest:'sha256:'+object.sha256,
        url:`https://api.github.com/repos/${repository}/releases/assets/2`,browser_download_url:`https://github.com/${repository}/releases/download/${draft?draftTag:tag}/one.zip`};
    const assets=populated?[expectedAsset]:[];
    const release={id:1,tag_name:tag,target_commitish:commit,draft,prerelease:false,body:'Authored notes.',
        url:`https://api.github.com/repos/${repository}/releases/1`,assets_url:`https://api.github.com/repos/${repository}/releases/1/assets`,
        html_url:`https://github.com/${repository}/releases/tag/${draft?draftTag:tag}`},calls=[],state={exists};
    const notFound=()=>Object.assign(new Error('Not Found'),{diagnostics:'gh: Not Found (HTTP 404)'});
    const execute=async(program,args)=>{
        assert.equal(program,'gh');
        calls.push(args);
        const endpoint=args.at(-1);
        if(args[0]==='api'){
            const base=`repos/${repository}`;
            if(endpoint===`${base}/releases`&&args.includes('POST')){
                assert.equal(state.exists,false,'An existing draft must not be recreated');
                for(const field of [`tag_name=${tag}`,`target_commitish=${commit}`,`body=${p.plan.body}`,'draft=true','prerelease=false'])assert.ok(args.includes(field));
                state.exists=true;release.draft=true;
                return JSON.stringify(state.createdRelease??release);
            }
            if(state.historical){
                const old=state.historical;
                if(endpoint===`${base}/git/ref/tags/${old.release.tag_name}`)return JSON.stringify({object:{type:'commit',sha:old.commit}});
                if(endpoint===`${base}/releases/tags/${old.release.tag_name}`){
                    if(old.release.draft)throw notFound();
                    return JSON.stringify(old.release);
                }
                if(endpoint===`${base}/releases/${old.release.id}/assets?per_page=100`){
                    assert.ok(args.includes('--paginate')&&args.includes('--slurp'));return JSON.stringify([old.assets]);
                }
            }
            if(endpoint===`${base}/git/ref/tags/${tag}`)return JSON.stringify({object:{type:'commit',sha:commit}});
            if(endpoint===`${base}/releases/tags/${tag}`){
                if(state.tagError)throw state.tagError;
                // The tag endpoint exposes published releases, not drafts.
                if(!state.exists||release.draft)throw notFound();
                return JSON.stringify(release);
            }
            if(endpoint===`${base}/releases?per_page=100`){
                assert.ok(args.includes('--paginate')&&args.includes('--slurp'));
                if(state.listError)throw state.listError;
                // Put the target on a later page to exercise complete pagination.
                return JSON.stringify(state.releasePages??[[{id:99,tag_name:'v2.4.2',draft:false}],state.exists?[release]:[],state.historical?[state.historical.release]:[]]);
            }
            if(endpoint===`${base}/releases/1`){
                if(state.idError)throw state.idError;
                if(!state.exists)throw notFound();
                return JSON.stringify(state.idRelease??release);
            }
            if(endpoint===`${base}/releases/1/assets?per_page=100`){
                assert.ok(args.includes('--paginate')&&args.includes('--slurp'));
                return JSON.stringify([assets]);
            }
            if(endpoint===`${base}/releases/latest`)return JSON.stringify(state.latest??{...release,draft:false,tag_name:release.draft?'v2.4.3':tag});
            assert.fail(`Unexpected GitHub API endpoint: ${endpoint}`);
        }
        assert.equal(args[0],'release');assert.equal(args[2],tag);
        assert.equal(args[args.indexOf('--repo')+1],repository);
        if(args[1]==='upload'){
            assert.ok(state.exists&&release.draft);assert.equal(args[3],object.file);
            assert.ok(!args.includes('--clobber'));assets.push(expectedAsset);
        }else if(args[1]==='edit'){
            release.draft=false;release.html_url=`https://github.com/${repository}/releases/tag/${tag}`;
            for(const asset of assets)asset.browser_download_url=`https://github.com/${repository}/releases/download/${tag}/${asset.name}`;
        }
        else assert.fail(`Unexpected GitHub command: ${args.join(' ')}`);
        return '';
    };
    return {provider:githubProvider({repository,execute,log:()=>{}}),p,assets,release,calls,execute,state};
}
test('GitHub resumes an existing draft without recreate or duplicate upload and rejects a different digest',async t=>{
    const {provider,p,assets,calls}=githubFixture(t);await provider.begin(p);
    assert.equal(await provider.inspect(p.plan.objects[0],null,p),'matching');await provider.assertReady(p);
    assert.ok(!calls.some(args=>(args[0]==='release'&&['create','upload'].includes(args[1]))||args.includes('POST')));
    assets[0].digest='sha256:'+'0'.repeat(64);
    await assert.rejects(provider.assertReady(p),/digest/);
});
test('a fresh GitHub provider can assert a draft ready although the published tag endpoint returns 404',async t=>{
    const {provider,p,calls}=githubFixture(t);
    await provider.assertReady(p);
    assert.ok(calls.some(args=>args.at(-1).endsWith('/releases?per_page=100')));
    assert.ok(!calls.some(args=>args[0]==='release'||args.includes('POST')));
});
test('a discovered draft keeps its ID through upload, readiness checks and promotion',async t=>{
    const {provider,p,release,calls,state}=githubFixture(t,{populated:false});
    await provider.begin(p);
    assert.equal(await provider.inspect(p.plan.objects[0],null,p),'missing');
    // Once selected, refreshing this draft must not rely on the published tag endpoint or listing.
    state.tagError=new Error('Tag endpoint must not be used after selecting the draft');
    state.listError=new Error('Release list must not be used after selecting the draft');
    await provider.upload(p.plan.objects[0],p);
    await provider.verify(p.plan.objects[0],p);
    await provider.assertReady(p);
    await provider.checkPromotion(p);
    await provider.promote(p);
    await provider.verifyPromotion(p);
    assert.equal(release.draft,false);
    assert.equal(calls.filter(args=>args[0]==='release'&&args[1]==='upload').length,1);
    assert.equal(calls.filter(args=>args[0]==='release'&&args[1]==='edit').length,1);
    assert.ok(!calls.some(args=>(args[0]==='release'&&args[1]==='create')||args.includes('POST')));
    assert.equal(calls.filter(args=>args.at(-1).endsWith('/releases?per_page=100')).length,1);
    assert.ok(calls.filter(args=>args.at(-1).endsWith('/releases/1')).length>=5);
});
test('only a successful empty complete listing permits creating a draft, which is then discovered by ID',async t=>{
    const {provider,p,calls}=githubFixture(t,{exists:false,populated:false});
    await provider.begin(p);
    await provider.upload(p.plan.objects[0],p);
    await provider.assertReady(p);
    const creates=calls.filter(args=>args[0]==='api'&&args.includes('POST'));
    assert.equal(creates.length,1);assert.ok(creates[0].includes('draft=true'));
    assert.ok(creates[0].includes(`target_commitish=${p.plan.commit}`));
    assert.equal(calls.filter(args=>args.at(-1).endsWith('/releases?per_page=100')).length,1);
    assert.ok(calls.some(args=>args.at(-1).endsWith('/releases/1')));
});
test('published releases still use the tag endpoint and preserve the no-upload guard',async t=>{
    const {provider,p,calls}=githubFixture(t,{draft:false});
    await provider.begin(p);await provider.assertReady(p);await provider.checkPromotion(p);await provider.verifyPromotion(p);
    await assert.rejects(provider.upload(p.plan.objects[0],p),/published/);
    assert.ok(calls.some(args=>args.at(-1).endsWith('/releases/tags/v2.4.4')));
    assert.ok(!calls.some(args=>args.at(-1).endsWith('/releases?per_page=100')||args[0]==='release'));
});
test('same-tag releases across different pages are ambiguous and cannot be recreated or adopted',async t=>{
    for(const secondDraft of [true,false]){
        const {provider,p,release,state,calls}=githubFixture(t);
        state.releasePages=[[release],[{...release,id:42,draft:secondDraft}]];
        await assert.rejects(provider.begin(p),/Duplicate GitHub releases/);
        assert.ok(!calls.some(args=>args[0]==='release'||args.includes('POST')));
    }
});
test('a conflicting published list entry or invalid draft ID cannot be adopted after a tag 404',async t=>{
    for(const [change,expected] of [[{draft:false},/lookup and release list disagree/],[{id:0},/Invalid GitHub release id/]]){
        const {provider,p,release,state,calls}=githubFixture(t);
        state.releasePages=[[{...release,...change}]];
        await assert.rejects(provider.begin(p),expected);
        assert.ok(!calls.some(args=>args[0]==='release'||args.includes('POST')));
    }
});
test('authorization, network and malformed list failures never mean a missing release',async t=>{
    const failures=[
        Object.assign(new Error('Forbidden'),{diagnostics:'gh: Forbidden (HTTP 403)'}),
        Object.assign(new Error('Not Found'),{diagnostics:'gh: Not Found (HTTP 404)'}),
        new Error('Connection reset'),
    ];
    for(const error of failures){
        const {provider,p,state,calls}=githubFixture(t);state.listError=error;
        await assert.rejects(provider.begin(p),actual=>actual===error);
        assert.ok(!calls.some(args=>args[0]==='release'||args.includes('POST')));
        assert.equal(fs.existsSync(path.join(p.stateDir,'authored-release-notes.md')),false);
    }
    for(const releasePages of [{},[{tag_name:'v2.4.4'}]]){
        const {provider,p,state,calls}=githubFixture(t);state.releasePages=releasePages;
        await assert.rejects(provider.begin(p),/Invalid paginated GitHub release response/);
        assert.ok(!calls.some(args=>args[0]==='release'||args.includes('POST')));
    }
});
test('non-404 errors from the tag endpoint cannot be hidden by a draft list lookup',async t=>{
    for(const error of [Object.assign(new Error('Forbidden'),{diagnostics:'gh: Forbidden (HTTP 403)'}),new Error('Network timeout')]){
        const {provider,p,state,calls}=githubFixture(t);state.tagError=error;
        await assert.rejects(provider.begin(p),actual=>actual===error);
        assert.ok(!calls.some(args=>args.at(-1).endsWith('/releases?per_page=100')||args[0]==='release'));
    }
});
test('refresh by pinned ID rejects disappearance and release identity or notes changes',async t=>{
    for(const [change,expected] of [
        [{id:42},/Different GitHub release id/],
        [{tag_name:'v2.4.5'},/Different GitHub release identity/],
        [{prerelease:true},/Different GitHub release identity/],
        [{draft:undefined},/Different GitHub release identity/],
        [{body:'Different notes'},/Different GitHub release notes/],
    ]){
        const {provider,p,release,state,calls}=githubFixture(t);await provider.begin(p);
        state.idRelease={...release,...change};
        await assert.rejects(provider.assertReady(p),expected);
        assert.ok(!calls.some(args=>args[0]==='release'||args.includes('POST')));
    }
    const {provider,p,state,calls}=githubFixture(t);await provider.begin(p);
    const error=Object.assign(new Error('Deleted draft'),{diagnostics:'gh: Not Found (HTTP 404)'});state.idError=error;
    await assert.rejects(provider.assertReady(p),actual=>actual===error);
    assert.equal(calls.filter(args=>args.at(-1).endsWith('/releases?per_page=100')).length,1);
    assert.ok(!calls.some(args=>args[0]==='release'||args.includes('POST')));
});
test('draft adoption retains asset closure, size, digest and URL validation',async t=>{
    for(const [change,expected] of [
        [{name:'unapproved.zip'},/Unexpected GitHub asset/],
        [{size:4},/Different GitHub asset size/],
        [{digest:undefined},/digest/],
        [{browser_download_url:'https://example.com/one.zip'},/Different GitHub asset URL/],
        [{state:'new'},/incomplete/],
    ]){
        const {provider,p,assets,calls}=githubFixture(t);Object.assign(assets[0],change);
        await assert.rejects(provider.assertReady(p),expected);
        assert.ok(!calls.some(args=>args[0]==='release'||args.includes('POST')));
    }
    const {provider,p,assets}=githubFixture(t);assets.push({...assets[0],id:3});
    await assert.rejects(provider.assertReady(p),/Duplicate GitHub asset/);
});
test('temporary asset URLs require the exact draft binding, API object identity and unaltered byte metadata',async t=>{
    const base='https://github.com/LoveMaker-art/noras-tavern/releases/';
    for(const [assetChange,releaseChange,expected] of [
        [{id:0},{},/Invalid GitHub asset id/],
        [{id:'2'},{},/Invalid GitHub asset id/],
        [{url:'https://api.github.com/repos/other/repo/releases/assets/2'},{},/Different GitHub asset API URL/],
        [{url:'https://api.github.com/repos/LoveMaker-art/noras-tavern/releases/assets/3'},{},/Different GitHub asset API URL/],
        [{browser_download_url:`${base}download/untagged-deadbeef/one.zip`},{},/Different GitHub asset URL/],
        [{browser_download_url:`${base}download/untagged-1d64a7233db611c820cf/other.zip`},{},/Different GitHub asset URL/],
        [{browser_download_url:`${base}download/untagged-1d64a7233db611c820cf/one.zip?token=extra`},{},/Different GitHub asset URL/],
        [{browser_download_url:'https://github.com/other/repo/releases/download/untagged-1d64a7233db611c820cf/one.zip'},{},/Different GitHub asset URL/],
        [{},{html_url:'https://github.com/other/repo/releases/tag/untagged-1d64a7233db611c820cf'},/Different GitHub draft URL/],
        [{},{html_url:`${base}tag/untagged-1d64a7233db611c820cf?extra=true`},/Invalid GitHub draft URL/],
        [{},{html_url:undefined},/Different GitHub draft URL/],
        [{},{url:'https://api.github.com/repos/LoveMaker-art/noras-tavern/releases/3'},/Different GitHub release API URL/],
        [{},{assets_url:'https://api.github.com/repos/LoveMaker-art/noras-tavern/releases/3/assets'},/Different GitHub release assets URL/],
        [{size:4},{},/Different GitHub asset size/],
        [{digest:'sha256:'+'0'.repeat(64)},{},/digest/],
    ]){
        const {provider,p,assets,release,calls}=githubFixture(t);
        Object.assign(assets[0],assetChange);Object.assign(release,releaseChange);
        await assert.rejects(provider.assertReady(p),expected);
        assert.ok(!calls.some(args=>args[0]==='release'||args.includes('POST')));
    }
    const {provider,p,assets}=githubFixture(t);
    assets[0].browser_download_url=`${base}download/v2.4.4/one.zip`;
    await provider.assertReady(p);
});
test('different draft asset names cannot share a single GitHub asset ID',async t=>{
    const {provider,p,assets}=githubFixture(t);
    p.plan.objects.push({...p.plan.objects[0],key:'releases/v2.4.4/two.zip'});
    assets.push({...assets[0],name:'two.zip'});
    await assert.rejects(provider.assertReady(p),/Duplicate GitHub asset id/);
});
test('a published release cannot retain a draft URL even if its page still has the same temporary tag',async t=>{
    const {provider,p,assets,release}=githubFixture(t);await provider.assertReady(p);
    const temporary=assets[0].browser_download_url;
    await provider.checkPromotion(p);await provider.promote(p);
    assert.equal(release.draft,false);
    assets[0].browser_download_url=temporary;
    release.html_url='https://github.com/LoveMaker-art/noras-tavern/releases/tag/untagged-1d64a7233db611c820cf';
    await assert.rejects(provider.verifyPromotion(p),/Different GitHub asset URL/);
    assets[0].browser_download_url='https://github.com/LoveMaker-art/noras-tavern/releases/download/v2.4.4/one.zip';
    await provider.verifyPromotion(p);
});
test('historical asset references remain formal, commit-bound and canonical while the target is a draft',async t=>{
    const repository='LoveMaker-art/noras-tavern',tag='v2.4.3',commit='b'.repeat(40);
    for(const [change,expected] of [
        [{},null],
        [{browser_download_url:`https://github.com/${repository}/releases/download/untagged-1d64a7233db611c820cf/old.zip`},/Different GitHub asset URL/],
        [{browser_download_url:`https://github.com/${repository}/releases/download/v2.4.4/old.zip`},/Different GitHub asset URL/],
        [{digest:'sha256:'+'0'.repeat(64)},/digest/],
        [{size:4},/Different GitHub asset size/],
    ]){
        const {provider,p,state,execute}=githubFixture(t);
        const reference={phase:'asset',key:`releases/${tag}/old.zip`,reference:true,assetReleaseTag:tag,sourceCommit:commit,size:3,sha256:'e'.repeat(64)};
        p.plan.objects.push(reference);
        state.historical={commit,release:{id:3,tag_name:tag,draft:false,prerelease:false,
            url:`https://api.github.com/repos/${repository}/releases/3`,assets_url:`https://api.github.com/repos/${repository}/releases/3/assets`},
        assets:[{id:4,url:`https://api.github.com/repos/${repository}/releases/assets/4`,name:'old.zip',state:'uploaded',size:3,digest:'sha256:'+reference.sha256,
            browser_download_url:`https://github.com/${repository}/releases/download/${tag}/old.zip`,...change}]};
        if(expected)await assert.rejects(provider.assertReady(p),expected);
        else{
            await provider.assertReady(p);assert.equal(await provider.inspect(reference,null,p),'matching');
            state.historical.release.draft=true;
            // A fresh provider must re-evaluate source publication and commit, not inherit a prior cache.
            await assert.rejects(githubProvider({repository,execute,log:()=>{}}).assertReady(p),/not a formal stable release/);
            state.historical.release.draft=false;state.historical.commit='c'.repeat(40);
            await assert.rejects(githubProvider({repository,execute,log:()=>{}}).assertReady(p),/tag differs/);
        }
    }
});
test('a remote tag change blocks publication independently from local source identity',async t=>{
    const fixture=githubFixture(t);const provider=githubProvider({repository:'LoveMaker-art/noras-tavern',execute:async(program,args)=>
        args.at(-1).includes('/git/ref/')?JSON.stringify({object:{type:'commit',sha:'b'.repeat(40)}}):fixture.execute(program,args),log:()=>{}});
    await assert.rejects(provider.begin(fixture.p),/tag differs/);
    assert.ok(!fixture.calls.some(args=>args[0]==='release'));
});
test('SourceForge adopts old partial-run bytes only after full hash verification and avoids repeat download with a bound receipt',async()=>{
    const object={key:'releases/v2.4.4/one.zip',size:3,sha256:'f'.repeat(64)},calls=[];
    const provider=sourceforgeProvider({upload:async()=>calls.push('upload'),
        readPublic:async(key,fetcher,timeout,options)=>{assert.equal(options.method,'HEAD');return new Response(null,{headers:{'content-length':'3'}});},
        verifyObject:async()=>calls.push('full-hash'),preventDowngrade:async()=>{},log:()=>{}});
    assert.equal(await provider.inspect(object,null),'matching');assert.deepEqual(calls,['full-hash']);
    assert.equal(await provider.inspect(object,{sha256:object.sha256,size:3,verifiedAt:'earlier'}),'matching');assert.deepEqual(calls,['full-hash']);
});
test('SourceForge authorization errors and wrong sizes are failures rather than missing files',async()=>{
    for(const response of [new Response(null,{status:403}),new Response(null,{headers:{'content-length':'4'}})]){
        let uploads=0;
        const provider=sourceforgeProvider({upload:async()=>uploads++,readPublic:async()=>response,verifyObject:async()=>{},preventDowngrade:async()=>{}});
        await assert.rejects(provider.inspect({key:'releases/v2.4.4/one.zip',size:3},null));assert.equal(uploads,0);
    }
});

test('new GitHub drafts bind the creation response ID even when the listing stays invisible',async t=>{
    const f=githubFixture(t,{exists:false});let hidden=0;
    const execute=async(program,args,options)=>{
        if(args[0]==='api'&&args.at(-1).endsWith('/releases?per_page=100')&&f.state.exists){hidden++;return '[[]]';}
        return f.execute(program,args,options);
    };
    const provider=githubProvider({repository:'LoveMaker-art/noras-tavern',execute,pauseImpl:async()=>{},log:()=>{}});
    await provider.begin(f.p);await provider.assertReady(f.p);
    assert.equal(f.calls.filter(args=>args[0]==='api'&&args.includes('POST')).length,1);
    assert.ok(!f.calls.some(args=>args[0]==='release'&&['edit','upload'].includes(args[1])));
    assert.equal(f.release.draft,true);assert.equal(hidden,0);
});
test('a newly created draft retries only bounded ID reads and never repeats creation',async t=>{
    for(const recover of [true,false]){
        const f=githubFixture(t,{exists:false});let reads=0;const waits=[];
        const execute=async(program,args,options)=>{
            if(args[0]==='api'&&args.at(-1).endsWith('/releases/1')&&(!recover||reads<2)){
                reads++;throw Object.assign(new Error('Not Found'),{diagnostics:'gh: Not Found (HTTP 404)'});
            }
            return f.execute(program,args,options);
        };
        const provider=githubProvider({repository:'LoveMaker-art/noras-tavern',execute,pauseImpl:async ms=>waits.push(ms),log:()=>{}});
        if(recover){await provider.begin(f.p);assert.equal(reads,2);assert.deepEqual(waits,[250,500]);}
        else{await assert.rejects(provider.begin(f.p),/Not Found/);assert.equal(reads,5);assert.equal(waits.length,4);}
        assert.equal(f.calls.filter(args=>args[0]==='api'&&args.includes('POST')).length,1);
        assert.ok(!f.calls.some(args=>args[0]==='release'&&['edit','upload'].includes(args[1])));
    }
});
test('a different creation response is refused before upload or discovery of another release',async t=>{
    const f=githubFixture(t,{exists:false});f.state.createdRelease={...f.release,tag_name:'v9.0.0'};
    await assert.rejects(f.provider.begin(f.p),/identity/);
    assert.ok(!f.calls.some(args=>args[0]==='release'&&['edit','upload'].includes(args[1])));
});

test('GitHub core publisher refuses an APP-owned plan before any remote command',async t=>{
    const f=githubFixture(t);f.p.plan.coreAnchor={tag:'v2.4.3',commit:'b'.repeat(40)};
    await assert.rejects(f.provider.begin(f.p),/Core publication cannot change APP channels/);
    assert.equal(f.calls.length,0);
});

test('SourceForge core pointer retry preserves its sealed identity and detects changed public bytes',async()=>{
    const release={tag_name:'v2.5.3',draft:false,prerelease:false},sha=bytes=>createHash('sha256').update(bytes).digest('hex');
    const objects=[['catalogue','releases/v2.5.3/release.json'],['channel','channels/stable.json']].map(([phase,key])=>{
        const bytes=Buffer.from(JSON.stringify(release));return {phase,key,bytes,size:bytes.length,sha256:sha(bytes)};
    });
    const remote=new Map([[objects[0].key,objects[0].sha256]]),calls=[];let fail=true;
    const p={plan:{tag:'v2.5.3',channel:'stable',objects},state:{sources:{sourceforge:{objects:{}}}}};
    const provider=sourceforgeProvider({upload:async object=>{calls.push(object.key);remote.set(object.key,object.sha256);
        if(fail){fail=false;throw Error('core pointer response unavailable');}},readPublic:async key=>new Response(null,{headers:{'content-length':String(objects.find(o=>o.key===key).size)}}),
        verifyObject:async object=>assert.equal(remote.get(object.key),object.sha256),preventDowngrade:async()=>{},log:()=>{}});
    await provider.checkPromotion(p);await assert.rejects(provider.promote(p),/response unavailable/);
    assert.equal(remote.get(objects[1].key),objects[1].sha256);
    await provider.checkPromotion(p);await provider.promote(p);await provider.verifyPromotion(p);
    assert.deepEqual(calls,['channels/stable.json','channels/stable.json']);
    remote.set(objects[1].key,'0'.repeat(64));await assert.rejects(provider.verifyPromotion(p));
});

test('GitHub concurrent uploads serialize release refreshes so sibling assets never overwrite each other',async t=>{
    const repository='LoveMaker-art/noras-tavern',tag='v3.0.0-beta.1',commit='a'.repeat(40);
    const objects=[1,2,3].map(i=>({phase:'asset',key:`releases/${tag}/part-${i}.tar.gz`,size:3,sha256:String(i).repeat(64),file:`/sealed/part-${i}.tar.gz`}));
    const p={plan:{tag,commit,channel:'beta',body:'Beta.\n',objects},stateDir:os.tmpdir()};
    const draftTag='untagged-1d64a7233db611c820cf',uploaded=[];
    const release={id:1,tag_name:tag,target_commitish:commit,draft:true,prerelease:true,body:'Beta.',
        url:`https://api.github.com/repos/${repository}/releases/1`,assets_url:`https://api.github.com/repos/${repository}/releases/1/assets`,
        html_url:`https://github.com/${repository}/releases/tag/${draftTag}`};
    let refreshCalls=0;
    const execute=async(program,args)=>{
        assert.equal(program,'gh');
        const endpoint=args.at(-1);
        if(args[0]==='api'){
            const base=`repos/${repository}`;
            if(endpoint===`${base}/git/ref/tags/${encodeURIComponent(tag)}`)return JSON.stringify({object:{type:'commit',sha:commit}});
            if(endpoint===`${base}/releases/tags/${encodeURIComponent(tag)}`)throw Object.assign(new Error('Not Found'),{diagnostics:'gh: Not Found (HTTP 404)'});
            if(endpoint===`${base}/releases?per_page=100`)return JSON.stringify([[release]]);
            if(endpoint===`${base}/releases/1`){
                const turn=++refreshCalls;
                await new Promise(resolve=>setTimeout(resolve,turn===2?30:5));
                return JSON.stringify(release);
            }
            if(endpoint===`${base}/releases/1/assets?per_page=100`)return JSON.stringify([[...uploaded]]);
            assert.fail(`Unexpected endpoint: ${endpoint}`);
        }
        assert.equal(args[0],'release');assert.equal(args[1],'upload');
        const object=objects.find(o=>o.file===args[3]);assert.ok(object);
        const id=10+objects.indexOf(object),name=path.basename(object.key);
        uploaded.push({id,name,state:'uploaded',size:object.size,digest:'sha256:'+object.sha256,
            url:`https://api.github.com/repos/${repository}/releases/assets/${id}`,
            browser_download_url:`https://github.com/${repository}/releases/download/${draftTag}/${name}`});
        return '';
    };
    const provider=githubProvider({repository,execute,log:()=>{}});
    await provider.begin(p);
    await Promise.all(objects.map(async object=>{
        assert.equal(await provider.inspect(object,null,p),'missing');
        await provider.upload(object,p);
        await provider.verify(object,p);
    }));
    await provider.assertReady(p);
    assert.equal(uploaded.length,3);
});

test('GitHub beta checkPromotion ignores unrelated legacy prerelease tags while still blocking beta downgrades',async()=>{
    const repository='LoveMaker-art/noras-tavern',tag='v3.0.0-beta.2',commit='b'.repeat(40);
    const p={plan:{tag,commit,channel:'beta',body:'Beta 2.\n',objects:[]},stateDir:os.tmpdir()};
    const draftRelease={id:99,tag_name:tag,target_commitish:commit,draft:true,prerelease:true,body:'Beta 2.',
        url:`https://api.github.com/repos/${repository}/releases/99`,assets_url:`https://api.github.com/repos/${repository}/releases/99/assets`,
        html_url:`https://github.com/${repository}/releases/tag/untagged-99`};
    let existingReleases=[
        draftRelease,
        {id:1,tag_name:'v2.5.8-beta.2',draft:false,prerelease:true},
        {id:2,tag_name:'launcher-test-upgrade-20260921-268bd11',draft:false,prerelease:true},
        {id:3,tag_name:'v2.0.8-rc.2',draft:false,prerelease:true},
    ];
    const execute=async(program,args)=>{
        assert.equal(program,'gh');
        const endpoint=args.at(-1);
        const base=`repos/${repository}`;
        if(endpoint===`${base}/git/ref/tags/${encodeURIComponent(tag)}`)return JSON.stringify({object:{type:'commit',sha:commit}});
        if(endpoint===`${base}/releases/tags/${encodeURIComponent(tag)}`)throw Object.assign(new Error('Not Found'),{diagnostics:'gh: Not Found (HTTP 404)'});
        if(endpoint===`${base}/releases?per_page=100`)return JSON.stringify([existingReleases]);
        if(endpoint===`${base}/releases/99`)return JSON.stringify(draftRelease);
        if(endpoint===`${base}/releases/99/assets?per_page=100`)return JSON.stringify([[]]);
        assert.fail(`Unexpected endpoint: ${endpoint}`);
    };
    const provider=githubProvider({repository,execute,log:()=>{}});
    await provider.begin(p);
    await provider.checkPromotion(p);
    existingReleases=[...existingReleases,{id:4,tag_name:'v3.0.0-beta.3',draft:false,prerelease:true}];
    await assert.rejects(provider.checkPromotion(p),/Refusing to downgrade GitHub channel/);
});
