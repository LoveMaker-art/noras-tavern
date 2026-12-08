import { describe } from 'node:test';

// Await each domain block so its hooks and global fixtures finish before the next.

// story-progress.test.mjs
await describe("story progress", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: test } = await import("node:test");
    const { NoraControlPlane } = await import("../dist/nora-control-plane.js");

    const result = () => ({schema:'nora-story-read/1',status:'ready',scope:{worldId:'world',worldName:'雾港',sessionId:'harbor',sessionName:'码头线'},source:{revision:'r1'},ledger:{timeline:['找到了地图。']},recent_history:[],read_only:true,model_called:false});
    function fixture(reply=result()) {
        const calls=[];
        return {calls,plane:new NoraControlPlane({}, {get:async()=>{throw Error('Do not scan the legacy all-session route');},post:async(route,body)=>{calls.push({route,body});return reply;}})};
    }
    test('one story read forwards names/section/budget and does not preload other worlds or recent chat', async()=>{
        const f=fixture(),request={worldName:'雾港',sessionName:'码头线',view:'objects',query:'钥匙',maxChars:3000};
        assert.deepEqual(await f.plane.storyProgress(request),result());
        assert.deepEqual(f.calls,[{route:'/api/nora-story-profile/read',body:request}]);
    });
    test('existing exact IDs and source-bound continuation use the same read-only endpoint',async()=>{
        for(const request of [{worldId:'world',sessionId:'harbor',includeRecent:true,recentLimit:4,maxChars:6000},{cursor:'source-bound-cursor'}]){
            const f=fixture(); await f.plane.storyProgress(request); assert.equal(f.calls.length,1);assert.deepEqual(f.calls[0].body,request);
        }
    });
    test('ambiguous names are returned as choices without silently reading the first branch',async()=>{
        const choices={schema:'nora-story-read/1',status:'choose-session',choices:[{worldId:'world',sessionId:'one',sessionName:'码头线'},{worldId:'world',sessionId:'two',sessionName:'图书馆线'}],ledger:{},recent_history:[],read_only:true,model_called:false};
        const f=fixture(choices);assert.deepEqual(await f.plane.storyProgress({worldName:'雾港'}),choices);assert.equal(f.calls.length,1);
    });
    test('the bridge refuses foreign scope, over-budget and model-generated responses',async()=>{
        for(const patch of [r=>r.scope.sessionId='foreign',r=>r.ledger.timeline=['x'.repeat(6001)],r=>r.model_called=true]){
            const value=result();patch(value);const f=fixture(value);
            await assert.rejects(f.plane.storyProgress({worldId:'world',sessionId:'harbor'}),error=>['NORA_STORY_SCOPE_UNCONFIRMED','NORA_STORY_RESULT_INVALID'].includes(error.code));
        }
    });

    test('cursor-only continuation can preserve recent-chat opt-in, explicit opt-out remains enforced', async()=>{
        const reply=result();reply.recent_history=[{role:'assistant',mes:'新的线索。'}];
        const f=fixture(reply);await f.plane.storyProgress({cursor:'scoped-opted-in-cursor'});
        await assert.rejects(f.plane.storyProgress({cursor:'scoped-opted-in-cursor',includeRecent:false}),e=>e.code==='NORA_STORY_RESULT_INVALID');
        await assert.rejects(f.plane.storyProgress({worldId:'world',sessionId:'harbor'}),e=>e.code==='NORA_STORY_RESULT_INVALID');
    });
});

// story-profile.test.mjs
await describe("story profile", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs/promises");
    const { default: os } = await import("node:os");
    const { default: path } = await import("node:path");
    const { default: test } = await import("node:test");
    const { NoraControlPlane } = await import("../dist/nora-control-plane.js");
    const { createToolRegistrar } = await import("../dist/tool-policy.js");

    test('explicit Nora reflection uses the manual endpoint with model deadline and never enables automatic reflection', async () => {
        const calls = [];
        const plane = new NoraControlPlane({ modelTimeoutMs: 360000 }, { post: async (...args) => { calls.push(args); return { ok: true, extraction_complete: true }; } });
        await plane.storyCheckpoint('world', true);
        assert.deepEqual(calls, [['/api/nora-story-profile/reflect', { world_id: 'world' }, { timeoutMs: 360000 }]]);
        assert.equal(calls.some(([route]) => route.endsWith('/settings') || route.endsWith('/checkpoint')), false);
    });

    test('manual reflection still rejects missing confirmation before making any request', async () => {
        const calls = [];
        const plane = new NoraControlPlane({ modelTimeoutMs: 360000 }, { post: async (...args) => calls.push(args) });
        await assert.rejects(plane.storyCheckpoint('world'), /requires confirm/);
        assert.deepEqual(calls, []);
    });

    test('MCP model-call permission remains required independently of write confirmation', async t => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nora-mcp-profile-policy-'));
        t.after(() => fs.rm(root, { recursive: true, force: true }));
        const calls = [];
        const http = { get: async route => { calls.push(['GET', route]); return { userDataRoot: root }; },
            post: async (...args) => { calls.push(['POST', ...args]); return { ok: true }; } };
        const config = { mode: 'operator', userDataRoot: root, modelTimeoutMs: 360000 };
        const plane = new NoraControlPlane(config, http);
        let invoke;
        const register = createToolRegistrar({ registerTool: (_name, _definition, handler) => { invoke = handler; } }, config, http);
        register('nora.story.checkpoint', 'Manual reflection', {}, async args => ({ content: [{ type: 'text', text: JSON.stringify(await plane.storyCheckpoint(args.worldId, args.confirm)) }] }));
        const denied = await invoke({ worldId: 'world', confirm: true });
        assert.equal(denied.isError, true);
        assert.equal(JSON.parse(denied.content[0].text).code, 'NORA_MODEL_CALL_NOT_AUTHORIZED');
        assert.deepEqual(calls, []);
        const accepted = await invoke({ worldId: 'world', confirm: true, allowModelCall: true });
        assert.notEqual(accepted.isError, true);
        assert.equal(calls[1][1], '/api/nora-story-profile/reflect');
    });

    test('checkpoint status remains read-only and preserves encoded world identity', async () => {
        const calls = [];
        const plane = new NoraControlPlane({}, { get: async (...args) => calls.push(args) });
        await plane.storyCheckpointStatus('world/with space');
        assert.deepEqual(calls, [['/api/nora-story-profile/checkpoint/world%2Fwith%20space']]);
    });

    test('retry is sent only for an explicit new potentially paid retry request', async () => {
        const calls = [];
        const plane = new NoraControlPlane({ modelTimeoutMs: 360000 }, { post: async (...args) => calls.push(args) });
        await plane.storyCheckpoint('world', true, true);
        assert.deepEqual(calls, [['/api/nora-story-profile/reflect', { world_id: 'world', retry: true }, { timeoutMs: 360000 }]]);
    });
});
