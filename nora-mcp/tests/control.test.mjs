import { describe } from 'node:test';

// 3.0 pure Vanilla ST control, policy, and discovery contract tests
await describe("control-3.0", async () => {
    const { default: test } = await import("node:test");
    const { default: assert } = await import("node:assert/strict");
    const { NoraRequestError } = await import("../dist/errors.js");
    const { loadConfig } = await import("../dist/config.js");
    const { allowedTool } = await import("../dist/tool-policy.js");
    const { StInspectionPlane } = await import("../dist/st/inspection-plane.js");

    test('configuration fails closed without data root or with a remote URL; operator is explicit', () => {
        const before = { ...process.env };
        try {
            delete process.env.ST_MCP_STATE_ROOT;
            delete process.env.NORA_MCP_STATE_ROOT;
            assert.throws(loadConfig, /STATE_ROOT/);
            process.env.ST_MCP_STATE_ROOT = '/tmp/fixture-state';
            delete process.env.ST_MCP_MODE;
            delete process.env.NORA_MCP_MODE;
            const cfg = loadConfig();
            assert.equal(cfg.mode, 'read-only');
            assert.equal(cfg.runtimeMode, 'vanilla-st');
            assert.equal(cfg.baseUrl, 'http://127.0.0.1:8000');
            process.env.ST_MCP_BASE_URL = 'https://remote.example';
            assert.throws(loadConfig, /loopback/);
        } finally {
            process.env = before;
        }
    });

    test('retired 1.x tools are never allowed in read-only or operator mode', () => {
        for (const retired of [
            'nora.world.list',
            'nora.world.delete',
            'nora.control.execute',
            'nora.library.save',
            'nora.backup.restore',
            'nora.control_map',
            'nora.config_locations',
            'nora.local_index',
            'st.chat.message.edit',
            'nora.capability.settle',
        ]) {
            assert.equal(allowedTool(retired, 'read-only'), false, `${retired} must not be allowed in read-only`);
            assert.equal(allowedTool(retired, 'operator'), false, `${retired} must not be allowed in operator`);
        }
        assert.equal(allowedTool('st.character.list', 'read-only'), true);
        assert.equal(allowedTool('st.preset.save', 'read-only'), false);
        assert.equal(allowedTool('st.preset.save', 'operator'), true);
    });

    test('ST registries do not expose raw extension credentials or disguise transport failure as empty configuration', async () => {
        const plane = new StInspectionPlane({
            baseUrl: 'http://127.0.0.1:8000',
            configPath: '/tmp/nonexistent-config.yaml',
            mcpRoot: '/tmp',
            projectRoot: '/tmp',
            stRoot: '/tmp',
        }, { get: async () => [{ name: 'example' }] });
        plane.settings = async () => ({
            extension_settings: {
                example: { api_key: 'fixture-secret', enabled: true },
                mvu_settings: { '额外模型解析配置': { '模型名称': 'fixture', 'api密钥': 'fixture-secret' } },
            },
        });
        const registry = await plane.extensionRegistry();
        assert.equal(registry.extensions[0].hasConfig, true);
        assert.equal(registry.extensions[0].config, undefined);
        assert.equal(registry.controlTool, 'st.extension.manage');
        assert.equal(registry.inventoryKind, 'discovered-modules');
        assert.equal(JSON.stringify(registry).includes('fixture-secret'), false);
        assert.equal(JSON.stringify(await plane.getMvuSettings()).includes('fixture-secret'), false);
        plane.settings = async () => { throw new NoraRequestError('offline', 'NORA_TRANSPORT_FAILED'); };
        await assert.rejects(plane.extensionRegistry(), { code: 'NORA_TRANSPORT_FAILED' });
        await assert.rejects(plane.regexRegistry(), { code: 'NORA_TRANSPORT_FAILED' });
    });

    test('ST discovery responses advertise pure 3.0 st.* mutation tools', async () => {
        const plane = new StInspectionPlane({
            baseUrl: 'http://127.0.0.1:8000',
            configPath: '/tmp/nonexistent-config.yaml',
            mcpRoot: '/tmp',
            projectRoot: '/tmp',
            stRoot: '/tmp',
        }, {
            post: async route => route === '/api/worldinfo/list' ? [] : { entries: {} },
        });
        const list = await plane.listWorldbooks();
        const book = await plane.inspectWorldbook('fixture');
        assert.notEqual(list.mutationTool, 'nora.control.execute');
        assert.notEqual(book.mutationTool, 'nora.control.execute');
    });
});

await describe("discovery", async () => {
    const { default: test } = await import("node:test");
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs/promises");
    const { fileURLToPath } = await import("node:url");
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
    const { READ_TOOLS, WRITE_TOOLS, visibleTools } = await import("../dist/tool-policy.js");
    const serverEntry = fileURLToPath(new URL('../dist/server.js', import.meta.url));

    test('server source declares exactly the 53 supported 3.0 MCP tools', async () => {
        const source = await fs.readFile(new URL('../src/server.ts', import.meta.url), 'utf8');
        const declared = [...source.matchAll(/server\.tool\(\s*["']([^"']+)["']/g)].map(match => match[1]).sort();
        const supported = [...new Set([...READ_TOOLS, ...WRITE_TOOLS])].sort();
        assert.equal(declared.length, 53);
        assert.deepEqual(declared, supported);
    });

    for (const mode of ['read-only', 'operator']) {
        test('actual stdio discovery enforces ' + mode, async () => {
            const client = new Client({ name: 'policy-test', version: '1' });
            const transport = new StdioClientTransport({
                command: process.execPath,
                args: [serverEntry],
                env: { ...process.env, ST_MCP_STATE_ROOT: '/tmp/mcp-discovery-unused', ST_MCP_MODE: mode },
                stderr: 'pipe',
            });
            await client.connect(transport);
            try {
                const { tools } = await client.listTools();
                const expected = visibleTools(mode).sort();
                assert.deepEqual(tools.map(x => x.name).sort(), expected);
                assert.ok(tools.some(x => x.name === 'st.chat.authors_note'), 'st.chat.authors_note must be exposed for read-only action:get');
                assert.ok(tools.every(x => x.annotations && x.annotations.readOnlyHint === READ_TOOLS.has(x.name)));
                const denied = await client.callTool({ name: 'st.dev.run', arguments: { command: 'sh', args: ['-c', 'exit 99'] } });
                assert.equal(denied.isError, true);
            } finally {
                await client.close();
            }
        });
    }
});
