import test from 'node:test';
import assert from 'node:assert/strict';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const mcpRoot = fileURLToPath(new URL('../..', import.meta.url));
const repoRoot = path.resolve(mcpRoot, '..');

function resolveVanillaStArchive() {
    const explicit = process.env.NORA_VANILLA_ST_ARCHIVE || '';
    if (explicit) return path.resolve(explicit);
    const cacheDir = process.env.NORA_VANILLA_ST_CACHE || path.join(repoRoot, '.cache', 'vanilla-st');
    return path.join(cacheDir, 'nora-vanilla-st-1.20.1.tar.gz');
}

function resolveTemplateDir() {
    const candidates = [
        path.join(repoRoot, 'deployment', 'install'),
        path.join(repoRoot, 'ops', 'installer'),
    ];
    for (const dir of candidates) {
        if (fsSync.existsSync(path.join(dir, 'vanilla_st_template.py'))) {
            return dir;
        }
    }
    throw new Error(`Could not locate vanilla_st_template.py under ${candidates.join(' or ')}`);
}

function resolvePythonBin() {
    const cacheDir = process.env.NORA_VANILLA_ST_CACHE || path.join(repoRoot, '.cache', 'vanilla-st');
    const venvRel = process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python';
    const candidates = [
        process.env.NORA_TEST_PYTHON,
        process.env.NORA_PYTHON,
        path.resolve(cacheDir, '..', 'test-venv', venvRel),
        path.join(repoRoot, '.cache', 'test-venv', venvRel),
        process.platform === 'win32' ? 'python' : 'python3',
    ].filter(Boolean);
    for (const candidate of candidates) {
        if (!path.isAbsolute(candidate) || fsSync.existsSync(candidate)) {
            return candidate;
        }
    }
    return process.platform === 'win32' ? 'python' : 'python3';
}

function allocateFreePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.once('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            srv.close(() => resolve(port));
        });
    });
}

async function waitForStReady(baseUrl, child, getLogs, timeoutMs = 30000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (child.exitCode !== null) {
            throw new Error(`Real SillyTavern exited prematurely (code=${child.exitCode}):\n${getLogs()}`);
        }
        try {
            const res = await fetch(`${baseUrl}/version`);
            if (res.ok) return await res.json();
        } catch {
            // keep waiting
        }
        await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`Timed out waiting for real SillyTavern at ${baseUrl}:\n${getLogs()}`);
}

test('US-005 Real blank-instance ST 1.20.1 end-to-end gate (vanilla_st_template.py + live ST 1.20.1 + stdio st-mcp)', { timeout: 120000 }, async (t) => {
    const archivePath = resolveVanillaStArchive();
    assert.ok(fsSync.existsSync(archivePath), `Locked ST 1.20.1 archive must exist at ${archivePath}`);
    const templateDir = resolveTemplateDir();
    const pythonBin = resolvePythonBin();

    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-mcp-real-blank-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));

    // 1. Extract locked ST 1.20.1 archive & install production deps (zero modifications)
    execFileSync('tar', ['-xzf', archivePath, '-C', root], { stdio: 'pipe' });
    const stRoot = path.join(root, 'SillyTavern-1.20.1');
    assert.ok(fsSync.existsSync(path.join(stRoot, 'server.js')), 'Extracted ST 1.20.1 must contain server.js');

    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    execFileSync(
        npmCmd,
        ['ci', '--omit=dev', '--prefer-offline', '--ignore-scripts', '--no-audit', '--no-fund'],
        { cwd: stRoot, stdio: 'pipe', timeout: 60000 },
    );

    // 2. Provision blank dataRoot via real deployment/install/vanilla_st_template.py
    const port = await allocateFreePort();
    const dataRoot = path.join(root, 'vanilla-st');
    const userDataRoot = path.join(dataRoot, 'default-user');
    const uploadRoot = path.join(root, 'imports');
    const logsDir = path.join(root, 'logs');
    const configPath = path.join(root, 'runtime', 'config.yaml');
    await fs.mkdir(uploadRoot, { recursive: true });
    await fs.mkdir(logsDir, { recursive: true });

    execFileSync(
        pythonBin,
        [
            '-c',
            `
import sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(templateDir)})
from vanilla_st_template import provision_vanilla_st_data
provision_vanilla_st_data(
    Path(${JSON.stringify(dataRoot)}),
    source_root=Path(${JSON.stringify(repoRoot)}),
    st_source_dir=Path(${JSON.stringify(stRoot)}),
    config_path=Path(${JSON.stringify(configPath)}),
    port=${port},
)
`,
        ],
        { stdio: 'pipe', timeout: 30000 },
    );

    // 3. Boot real SillyTavern 1.20.1 process
    let stLogs = '';
    const stProc = spawn(
        process.execPath,
        [path.join(stRoot, 'server.js'), '--configPath', configPath, '--dataRoot', dataRoot, '--port', String(port)],
        { cwd: stRoot, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    stProc.stdout.on('data', (chunk) => { stLogs += chunk.toString('utf8'); });
    stProc.stderr.on('data', (chunk) => { stLogs += chunk.toString('utf8'); });
    t.after(async () => {
        if (stProc.exitCode === null) {
            stProc.kill('SIGTERM');
            await new Promise((resolve) => {
                const timer = setTimeout(() => {
                    try { stProc.kill('SIGKILL'); } catch {}
                    resolve();
                }, 4000);
                stProc.once('exit', () => { clearTimeout(timer); resolve(); });
            });
        }
    });

    const baseUrl = `http://127.0.0.1:${port}`;
    const version = await waitForStReady(baseUrl, stProc, () => stLogs);
    assert.equal(version.pkgVersion, '1.20.1');

    // 4. Connect real stdio st-mcp client in vanilla-st operator mode
    const client = new Client({ name: 'real-blank-baseline-test', version: '1.0.0' });
    await client.connect(new StdioClientTransport({
        command: process.execPath,
        args: [path.join(mcpRoot, 'dist', 'server.js')],
        env: {
            PATH: process.env.PATH || '',
            ST_MCP_MODE: 'operator',
            ST_MCP_RUNTIME_MODE: 'vanilla-st',
            ST_MCP_STATE_ROOT: root,
            ST_MCP_ST_ROOT: stRoot,
            ST_MCP_NATIVE_DATA_ROOT: dataRoot,
            ST_MCP_USER_DATA_ROOT: userDataRoot,
            ST_MCP_UPLOAD_ROOT: uploadRoot,
            ST_MCP_CONFIG_PATH: configPath,
            ST_MCP_BASE_URL: baseUrl,
            ST_MCP_LOG_DIRS: logsDir,
        },
        stderr: 'pipe',
    }));
    t.after(() => client.close().catch(() => {}));

    const call = async (name, args = {}) => {
        const res = await client.callTool({ name, arguments: args });
        return { isError: res.isError === true, data: JSON.parse(res.content[0].text) };
    };

    // === A. Blank-instance read-only hydration (zero browser ever opened) ===
    const blankSnapshotSingle = await call('st.play.snapshot', {});
    assert.equal(blankSnapshotSingle.isError, false, JSON.stringify(blankSnapshotSingle.data));
    assert.equal(blankSnapshotSingle.data.status, 'no-characters');
    assert.equal(blankSnapshotSingle.data.target, null);
    assert.deepEqual(blankSnapshotSingle.data.recentCandidates, []);

    const blankSnapshotAll = await call('st.play.snapshot', { all: true });
    assert.equal(blankSnapshotAll.isError, false, JSON.stringify(blankSnapshotAll.data));
    assert.equal(blankSnapshotAll.data.mode, 'multi-card');
    assert.equal(blankSnapshotAll.data.status, 'no-characters');
    assert.equal(blankSnapshotAll.data.totalCharacters, 0);
    assert.equal(blankSnapshotAll.data.returnedCount, 0);
    assert.deepEqual(blankSnapshotAll.data.cards, []);

    const extRegistry = await call('st.extension.registry');
    assert.equal(extRegistry.isError, false, JSON.stringify(extRegistry.data));
    const apExt = extRegistry.data.extensions?.find((e) => e.name === 'third-party/advanced-preset' || e.name === 'advanced-preset');
    assert.ok(apExt, `Blank baseline must include advanced-preset extension: ${JSON.stringify(extRegistry.data.extensions)}`);
    assert.equal(apExt.enabled, true, 'advanced-preset must be enabled by default on blank baseline');

    const apUninstallBlocked = await call('st.extension.manage', {
        action: 'uninstall',
        extensionName: 'advanced-preset',
        confirm: true,
    });
    assert.equal(apUninstallBlocked.isError, true, 'Uninstalling built-in advanced-preset must be blocked');
    assert.equal(apUninstallBlocked.data.code, 'NORA_EXTENSION_RESERVED_NAME');

    const ledgerExt = extRegistry.data.extensions?.find((e) => e.name === 'third-party/nora-story-ledger' || e.name === 'nora-story-ledger');
    assert.ok(ledgerExt, `Blank baseline must include nora-story-ledger extension: ${JSON.stringify(extRegistry.data.extensions)}`);
    assert.equal(ledgerExt.enabled, true, 'nora-story-ledger must be enabled by default on blank baseline');

    const ledgerUninstallBlocked = await call('st.extension.manage', {
        action: 'uninstall',
        extensionName: 'nora-story-ledger',
        confirm: true,
    });
    assert.equal(ledgerUninstallBlocked.isError, true, 'Uninstalling built-in nora-story-ledger must be blocked');
    assert.equal(ledgerUninstallBlocked.data.code, 'NORA_EXTENSION_RESERVED_NAME');

    const listedTools = (await client.listTools()).tools;
    assert.equal(listedTools.length, 55, `Blank baseline stdio st-mcp must expose 55 tools, got ${listedTools.length}`);
    const ledgerReadBlank = await call('st.ledger.read', {});
    assert.equal(ledgerReadBlank.isError, false, JSON.stringify(ledgerReadBlank.data));
    assert.equal(ledgerReadBlank.data.status, 'no-character');

    const apSettings = await call('st.extension.manage', { action: 'settings_get', extensionKey: 'advancedPreset' });
    assert.equal(apSettings.isError, false, JSON.stringify(apSettings.data));
    assert.deepEqual(apSettings.data.settings?.presets?.petals?.active?.ref, {
        kind: 'recommended',
        id: 'deepseek-tool',
    });
    assert.equal(apSettings.data.settings?.presets?.petals?.active?.diff?.connection?.assumeToolSupport, true);

    const presetList = await call('st.preset.list');
    assert.equal(presetList.isError, false, JSON.stringify(presetList.data));
    assert.equal(presetList.data.activeChatPreset, 'AP · Petals Preset');
    assert.equal(presetList.data.activeSettings?.openai_max_context, 1000000);
    assert.equal(presetList.data.activeSettings?.openai_max_tokens, 16384);
    assert.ok(presetList.data.activeSettings?.promptCount >= 12);
    assert.ok(presetList.data.presetsByApi.openai.includes('AP · Petals Preset'));
    assert.ok(presetList.data.presetsByApi.openai.includes('Default'));
    assert.ok(presetList.data.presetsByApi.reasoning.includes('DeepSeek'));

    const defaultInspect = await call('st.preset.inspect', { name: 'Default', apiId: 'openai' });
    assert.equal(defaultInspect.isError, false, JSON.stringify(defaultInspect.data));
    assert.ok(defaultInspect.data.promptCount >= 12);

    const personaList = await call('st.user_persona.manage', { action: 'list' });
    assert.equal(personaList.isError, false, JSON.stringify(personaList.data));
    assert.equal(personaList.data.activePersona?.name, 'User');
    assert.equal(personaList.data.activePersona?.avatarId, 'user-default.png');

    const bgList = await call('st.background.manage', { action: 'list' });
    assert.equal(bgList.isError, false, JSON.stringify(bgList.data));
    assert.equal(bgList.data.activeBackground, '__transparent.png');
    assert.equal(bgList.data.fitting, 'classic');

    const advUi = await call('st.advanced_ui.manage', { action: 'get' });
    assert.equal(advUi.isError, false, JSON.stringify(advUi.data));
    assert.ok(advUi.data.availableMovingUiPresets?.includes('Default'));
    assert.ok(Array.isArray(advUi.data.logitBias?.bias_presets?.['Anti-bond']));

    // === B. Preset derive / save / apply / restore against real ST ===
    const derived = await call('st.preset.save', {
        name: 'WarmNight',
        apiId: 'openai',
        sampling: { temperature: 0.85 },
        selectActive: true,
        confirm: true,
    });
    assert.equal(derived.isError, false, JSON.stringify(derived.data));
    assert.ok(derived.data.promptCount >= 12, 'derived preset must not be promptCount: 0 shell');
    assert.equal(derived.data.activeSummary?.temperature, 0.85);
    assert.equal(derived.data.activeSummary?.openai_max_context, 1000000);

    const appliedDefault = await call('st.preset.manage', { action: 'apply', presetName: 'Default' });
    assert.equal(appliedDefault.isError, false, JSON.stringify(appliedDefault.data));

    const restoredDefault = await call('st.preset.manage', { action: 'restore', name: 'Default', apiId: 'openai', confirm: true });
    assert.equal(restoredDefault.isError, false, JSON.stringify(restoredDefault.data));

    // === C. Official Dark Lite theme get & apply ===
    const darkLiteGet = await call('st.theme.manage', { action: 'get', name: 'Dark Lite' });
    assert.equal(darkLiteGet.isError, false, JSON.stringify(darkLiteGet.data));
    assert.equal(darkLiteGet.data.theme.name, 'Dark Lite');

    const darkLiteApply = await call('st.theme.manage', { action: 'apply', name: 'Dark Lite', confirm: true });
    assert.equal(darkLiteApply.isError, false, JSON.stringify(darkLiteApply.data));

    // === D. Card creation with worldbook + userPersona + automatic floor-0 initial chat seeding ===
    const createdCard = await call('st.card.create', {
        name: '沈明澜',
        description: '旧港灯塔守望者，沉静寡言。',
        firstMes: '海雾漫过石阶，她点亮了煤油灯。',
        alternateGreetings: ['午夜钟声响起，她推开灯塔顶层的铁门。'],
        worldbook: {
            name: '旧港灯塔档案',
            entries: [
                { title: '旧港灯塔', keys: ['灯塔', '旧港'], content: '建于百年前的石砌灯塔。' },
            ],
        },
        userPersona: {
            name: '周叙白',
            description: '新来的港口测绘员',
        },
        confirm: true,
    });
    assert.equal(createdCard.isError, false, JSON.stringify(createdCard.data));
    assert.equal(createdCard.data.avatar, '沈明澜.png');
    assert.equal(createdCard.data.worldbook, '旧港灯塔档案');
    assert.equal(createdCard.data.userPersonaBound?.name, '周叙白');
    assert.equal(createdCard.data.userPersonaBound?.boundCharacter, '沈明澜.png');
    assert.equal(createdCard.data.initialChatSeeded, true, `st.card.create must seed floor-0 chat: ${JSON.stringify(createdCard.data)}`);
    assert.ok(typeof createdCard.data.chat === 'string' && createdCard.data.chat.length > 0);

    const createdInspect = await call('st.character.inspect', { avatar: '沈明澜' });
    assert.equal(createdInspect.isError, false, JSON.stringify(createdInspect.data));
    assert.equal(createdInspect.data.card.chat, createdCard.data.chat, 'Real ST character card must persist bound chat pointer');

    const seededJsonlPath = path.join(userDataRoot, 'chats', '沈明澜', `${createdCard.data.chat}.jsonl`);
    const seededLines = (await fs.readFile(seededJsonlPath, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(seededLines.length, 2, 'Seeded floor-0 chat must have metadata header + floor-0 greeting');
    assert.ok(seededLines[0].chat_metadata && typeof seededLines[0].chat_metadata.integrity === 'string');
    assert.equal(seededLines[1].name, '沈明澜');
    assert.equal(seededLines[1].is_user, false);
    assert.equal(seededLines[1].mes, '海雾漫过石阶，她点亮了煤油灯。');
    assert.equal(seededLines[1].swipe_id, 0);
    assert.deepEqual(seededLines[1].swipes, [
        '海雾漫过石阶，她点亮了煤油灯。',
        '午夜钟声响起，她推开灯塔顶层的铁门。',
    ]);
    assert.equal(seededLines[1].swipe_info.length, 2);

    const recentAfterCreate = await call('st.chat.manage', { action: 'recent', limit: 5 });
    assert.equal(recentAfterCreate.isError, false, JSON.stringify(recentAfterCreate.data));
    assert.equal(recentAfterCreate.data.chats?.[0]?.avatar, '沈明澜.png', 'Newly created card must appear #1 in Recent Chats');

    // === D2. Regular st.character.import seeds floor-0 chat; tavern_helper card skips (0 chats); existing chat preserved ===
    const regularImportPath = path.join(uploadRoot, 'regular-import.json');
    await fs.writeFile(regularImportPath, JSON.stringify({
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: {
            name: '白露茶客',
            description: '常在雨天来喝茶的说书人。',
            personality: '',
            scenario: '',
            first_mes: '茶香刚起，他放下折扇。',
            mes_example: '',
            creator_notes: '',
            system_prompt: '',
            post_history_instructions: '',
            alternate_greetings: ['临窗听雨时，他递来一本旧笔记。', '霜降清晨，他在门檐下抖落斗篷。'],
            tags: [],
            creator: 'test',
            character_version: '1.0',
            extensions: {},
        },
    }));
    const regularImported = await call('st.character.import', { filePath: regularImportPath, confirm: true });
    assert.equal(regularImported.isError, false, JSON.stringify(regularImported.data));
    assert.equal(regularImported.data.initialChatSeeded, true);
    assert.ok(typeof regularImported.data.chat === 'string' && regularImported.data.chat.length > 0);
    const regularSeededPath = path.join(
        userDataRoot,
        'chats',
        regularImported.data.avatar.replace(/\.png$/i, ''),
        `${regularImported.data.chat}.jsonl`,
    );
    const regularSeededLines = (await fs.readFile(regularSeededPath, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(regularSeededLines.length, 2);
    assert.deepEqual(regularSeededLines[1].swipes, [
        '茶香刚起，他放下折扇。',
        '临窗听雨时，他递来一本旧笔记。',
        '霜降清晨，他在门檐下抖落斗篷。',
    ]);
    assert.equal(regularSeededLines[1].swipe_info.length, 3);

    const helperImportPath = path.join(uploadRoot, 'helper-script-card.json');
    await fs.writeFile(helperImportPath, JSON.stringify({
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: {
            name: '脚本学园',
            description: '携带 tavern_helper 脚本的复杂卡。',
            personality: '',
            scenario: '',
            first_mes: '学园钟声响起。',
            mes_example: '',
            creator_notes: '',
            system_prompt: '',
            post_history_instructions: '',
            alternate_greetings: [],
            tags: [],
            creator: 'test',
            character_version: '1.0',
            extensions: {
                tavern_helper: {
                    scripts: [{ id: 'th-init', name: 'InitVars', enabled: true, content: 'console.log("init");' }],
                },
            },
        },
    }));
    const helperImported = await call('st.character.import', { filePath: helperImportPath, confirm: true });
    assert.equal(helperImported.isError, false, JSON.stringify(helperImported.data));
    assert.equal(helperImported.data.initialChatSeeded, false);
    assert.equal(helperImported.data.initialChatSkippedReason, 'has_tavern_helper_scripts');
    const helperDirName = helperImported.data.avatar.replace(/\.png$/i, '');
    const helperChatFiles = await fs.readdir(path.join(userDataRoot, 'chats', helperDirName)).catch(() => []);
    assert.deepEqual(
        helperChatFiles.filter((f) => f.endsWith('.jsonl')),
        [],
        'Card with tavern_helper scripts must keep 0 pre-seeded .jsonl files on real ST',
    );

    // Pre-existing chat under preserved target name must NEVER be overwritten or duplicated
    const preserveDir = path.join(userDataRoot, 'chats', '既有存档测试');
    await fs.mkdir(preserveDir, { recursive: true });
    const preserveChatFile = path.join(preserveDir, 'legacy-session.jsonl');
    const preserveContent = `${JSON.stringify({ user_name: 'User', character_name: '既有存档测试', chat_metadata: {} })}\n${JSON.stringify({ name: '既有存档测试', is_user: false, mes: '旧聊天记录不可覆盖' })}\n`;
    await fs.writeFile(preserveChatFile, preserveContent, 'utf8');
    const preserveCardPath = path.join(uploadRoot, 'preserve-chat.json');
    await fs.writeFile(preserveCardPath, JSON.stringify({
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: {
            name: '既有存档测试',
            description: '已有聊天存档。',
            personality: '',
            scenario: '',
            first_mes: '不应覆盖既有存档。',
            mes_example: '',
            creator_notes: '',
            system_prompt: '',
            post_history_instructions: '',
            alternate_greetings: [],
            tags: [],
            creator: 'test',
            character_version: '1.0',
            extensions: {},
        },
    }));
    const preserveImported = await call('st.character.import', {
        filePath: preserveCardPath,
        preservedName: '既有存档测试',
        confirm: true,
    });
    assert.equal(preserveImported.isError, false, JSON.stringify(preserveImported.data));
    assert.equal(preserveImported.data.initialChatSeeded, false);
    assert.equal(preserveImported.data.initialChatSkippedReason, 'existing_chats');
    assert.deepEqual(await fs.readdir(preserveDir), ['legacy-session.jsonl']);
    assert.equal(await fs.readFile(preserveChatFile, 'utf8'), preserveContent);

    // === E. Default Quick Reply edit + characterConfigs bind_character (omitted .png) ===
    const qrAdd = await call('st.quick_reply.manage', {
        action: 'add_item',
        name: 'Default',
        item: { label: '继续', message: '/continue' },
        confirm: true,
    });
    assert.equal(qrAdd.isError, false, JSON.stringify(qrAdd.data));

    const qrBind = await call('st.quick_reply.manage', {
        action: 'bind_character',
        name: 'Default',
        avatar: '沈明澜',
        confirm: true,
    });
    assert.equal(qrBind.isError, false, JSON.stringify(qrBind.data));
    const qrReg = await call('st.quick_reply.manage', { action: 'list' });
    assert.equal(qrReg.isError, false, JSON.stringify(qrReg.data));
    assert.ok(qrReg.data.characterConfigs?.['沈明澜.png'], 'QR binding must persist in characterConfigs');

    // === F. Omitted .png across group / character rename / worldbook rename cascades ===
    const groupRes = await call('st.group.manage', {
        action: 'upsert',
        name: '灯塔夜谈',
        members: ['沈明澜'],
    });
    assert.equal(groupRes.isError, false, JSON.stringify(groupRes.data));
    assert.deepEqual(groupRes.data.group.members, ['沈明澜.png']);

    const renamedChar = await call('st.character.manage', {
        action: 'rename',
        avatar: '沈明澜',
        newName: '沈明澜改',
    });
    assert.equal(renamedChar.isError, false, JSON.stringify(renamedChar.data));
    assert.equal(renamedChar.data.avatar, '沈明澜改.png');

    const groupAfterRename = await call('st.group.manage', { action: 'list' });
    assert.deepEqual(groupAfterRename.data.groups[0].members, ['沈明澜改.png']);

    const qrRegAfterRename = await call('st.quick_reply.manage', { action: 'list' });
    assert.ok(qrRegAfterRename.data.characterConfigs?.['沈明澜改.png']);
    assert.equal(qrRegAfterRename.data.characterConfigs?.['沈明澜.png'], undefined);

    const personasAfterRename = await call('st.user_persona.manage', { action: 'list' });
    assert.equal(personasAfterRename.isError, false, JSON.stringify(personasAfterRename.data));
    const boundPersonaAfter = personasAfterRename.data.personas.find((p) => p.name === '周叙白');
    assert.ok(boundPersonaAfter, 'exclusive persona must exist in st.user_persona.manage(list)');
    assert.deepEqual(boundPersonaAfter.connections, [{ type: 'character', id: '沈明澜改.png' }]);
    assert.equal(personasAfterRename.data.defaultPersona, null, 'defaultPersona must remain untouched on blank instance');

    const wbRenamed = await call('st.worldbook.manage', {
        action: 'rename',
        book: '旧港灯塔档案',
        newName: '新港灯塔档案',
        confirm: true,
    });
    assert.equal(wbRenamed.isError, false, JSON.stringify(wbRenamed.data));
    const charInspected = await call('st.character.inspect', { avatar: '沈明澜改' });
    assert.equal(charInspected.isError, false, JSON.stringify(charInspected.data));
    assert.equal(charInspected.data.card.data.extensions.world, '新港灯塔档案');

    // === G. Export to uploadRoot/exports/ -> preflight -> re-import round-trip (card & chat) ===
    const exportedCard = await call('st.character.manage', {
        action: 'export',
        avatar: '沈明澜改',
        format: 'png',
    });
    assert.equal(exportedCard.isError, false, JSON.stringify(exportedCard.data));
    assert.ok(exportedCard.data.exportPath.startsWith(path.join(uploadRoot, 'exports') + path.sep));

    const preflighted = await call('st.card.preflight', { filePath: exportedCard.data.exportPath });
    assert.equal(preflighted.isError, false, JSON.stringify(preflighted.data));

    const reimported = await call('st.character.import', { filePath: exportedCard.data.exportPath, confirm: true });
    assert.equal(reimported.isError, false, JSON.stringify(reimported.data));

    // Seed a real chat under 沈明澜改, export to uploadRoot/exports/, then re-import with omitted .png
    const chatDir = path.join(userDataRoot, 'chats', '沈明澜改');
    await fs.mkdir(chatDir, { recursive: true });
    await fs.writeFile(
        path.join(chatDir, 'night-watch.jsonl'),
        `${JSON.stringify({ user_name: 'User', character_name: '沈明澜改', chat_metadata: {} })}\n${JSON.stringify({ name: '沈明澜改', is_user: false, mes: '潮声渐近。' })}\n`,
    );
    const exportedChat = await call('st.chat.manage', {
        action: 'export',
        avatar: '沈明澜改',
        chatFile: 'night-watch.jsonl',
        format: 'jsonl',
        confirm: true,
    });
    assert.equal(exportedChat.isError, false, JSON.stringify(exportedChat.data));
    assert.ok(exportedChat.data.exportPath.startsWith(path.join(uploadRoot, 'exports') + path.sep));
    const reimportedChat = await call('st.chat.manage', {
        action: 'import',
        filePath: exportedChat.data.exportPath,
        avatar: '沈明澜改',
    });
    assert.equal(reimportedChat.isError, false, JSON.stringify(reimportedChat.data));

    // === H. st.play.snapshot 1-call 4-layer snapshot + spoiler shield against real ST 1.20.1 ===
    const secretTwist = '灯塔地下埋藏着早已沉没的秘银舱，只有触发剧情后才揭晓';
    const addSecretEntry = await call('st.worldbook.entry', {
        action: 'upsert',
        book: '新港灯塔档案',
        comment: '<!-- ACU_META --> 地下秘银舱真相',
        key: ['地下室', '秘银'],
        constant: false,
        content: secretTwist,
    });
    assert.equal(addSecretEntry.isError, false, JSON.stringify(addSecretEntry.data));

    const snap = await call('st.play.snapshot', { avatar: '沈明澜改' });
    assert.equal(snap.isError, false, JSON.stringify(snap.data));
    const snapSerialized = JSON.stringify(snap.data);
    assert.ok(snapSerialized.length <= 12000, `Real ST snapshot must be <=12000 chars, got ${snapSerialized.length}`);
    assert.equal(snapSerialized.includes(secretTwist), false, 'Real ST snapshot must not leak constant:false plot twist content');
    assert.equal(snap.data.schema, 'st-play-snapshot/v1');
    assert.equal(snap.data.target.avatar, '沈明澜改.png');
    assert.ok(snap.data.cardOpening.firstGreeting.visibleText.includes('煤油灯'));
    assert.equal(snap.data.worldbook.primaryBook, '新港灯塔档案');
    assert.ok(snap.data.worldbook.directory.some((e) => e.title === '地下秘银舱真相' && e.triggerMode === 'keyword'));
    assert.equal(snap.data.sessionAndPreset.latestChat.recentMessages.length, 1);
    assert.equal(snap.data.sessionAndPreset.activePreset.name, 'Default');

    // === I. Real ST 1.20.1 Stage 1.5: disabled worldbook authorGuide, character variable set/delete (__@@UNSET@@__), & preset atomic surgery ===
    const addAuthorFaq = await call('st.worldbook.entry', {
        action: 'upsert',
        book: '新港灯塔档案',
        comment: '【必看】作者玩法说明 FAQ',
        key: [],
        constant: false,
        disable: true,
        content: '游玩说明：先检查灯塔油量，再自由探索港口支线。',
    });
    assert.equal(addAuthorFaq.isError, false, JSON.stringify(addAuthorFaq.data));

    const snapWithFaq = await call('st.play.snapshot', { avatar: '沈明澜改' });
    assert.equal(snapWithFaq.isError, false, JSON.stringify(snapWithFaq.data));
    assert.ok(
        Array.isArray(snapWithFaq.data.worldbook?.authorGuides)
        && snapWithFaq.data.worldbook.authorGuides.some((g) => g.enabled === false && g.preview.includes('灯塔油量')),
        `Expected disabled authorGuide in real ST snapshot: ${JSON.stringify(snapWithFaq.data.worldbook)}`,
    );
    assert.equal(JSON.stringify(snapWithFaq.data).includes(secretTwist), false);

    // Character variable set + get (masked) + delete via real ST 1.20.1 /api/characters/merge-attributes (__@@UNSET@@__)
    const setCharVar = await call('st.variables.manage', {
        action: 'set',
        scope: 'character',
        avatar: '沈明澜改',
        key: 'auxApi',
        value: { url: 'https://aux.example/v1', apiKey: 'sk-real-st-subkey-1234', model: 'gpt-4o-mini' },
        allowSecretWrite: true,
        confirm: true,
    });
    assert.equal(setCharVar.isError, false, JSON.stringify(setCharVar.data));
    assert.equal(setCharVar.data.value.apiKey, '<REDACTED>');
    assert.equal(JSON.stringify(setCharVar.data).includes('sk-real-st-subkey-1234'), false);

    const getCharVar = await call('st.variables.manage', {
        action: 'get',
        scope: 'character',
        avatar: '沈明澜改',
        key: 'auxApi',
    });
    assert.equal(getCharVar.isError, false, JSON.stringify(getCharVar.data));
    assert.equal(getCharVar.data.found, true);
    assert.equal(getCharVar.data.value.url, 'https://aux.example/v1');
    assert.equal(getCharVar.data.value.apiKey, '<REDACTED>');

    const delCharVar = await call('st.variables.manage', {
        action: 'delete',
        scope: 'character',
        avatar: '沈明澜改',
        key: 'auxApi',
        confirm: true,
    });
    assert.equal(delCharVar.isError, false, JSON.stringify(delCharVar.data));
    assert.equal(delCharVar.data.deleted, true);

    const getCharVarAfterDel = await call('st.variables.manage', {
        action: 'get',
        scope: 'character',
        avatar: '沈明澜改',
        key: 'auxApi',
    });
    assert.equal(getCharVarAfterDel.data.found, false);

    // Preset atomic surgery (basePresetName + promptPatches + presetRegexPatch + partial preset_upsert)
    const surgicalPreset = await call('st.preset.save', {
        name: 'WarmNight-Surgery',
        apiId: 'openai',
        basePresetName: 'WarmNight',
        promptPatches: [
            { identifier: 'main', name: 'Main Tuned', enabled: true },
        ],
        presetRegexPatch: { clearAll: true },
        confirm: true,
    });
    assert.equal(surgicalPreset.isError, false, JSON.stringify(surgicalPreset.data));
    assert.deepEqual(surgicalPreset.data.promptPatchesApplied, ['main']);

    // === J. Real ST 1.20.1 shallow:true /api/characters/all + st.character.manage(enable_card_runtime, all: true) ===
    const statusBarCard = await call('st.card.create', {
        name: '雾港观察员',
        description: '携带原生状态栏正则的测试角色。',
        firstMes: '雨点敲在舷窗上。',
        statusBar: {
            title: '港务状态',
            fields: [
                { label: '体力', initialValue: '100/100' },
                { label: '雾度', initialValue: '浓雾' },
            ],
        },
        confirm: true,
    });
    assert.equal(statusBarCard.isError, false, JSON.stringify(statusBarCard.data));
    const regexCardAvatar = statusBarCard.data.avatar;
    assert.equal(regexCardAvatar, '雾港观察员.png');

    // Verify real ST 1.20.1 /api/characters/all returns shallow:true stripped entries
    const csrfRes = await fetch(`${baseUrl}/csrf-token`);
    assert.equal(csrfRes.ok, true);
    const { token: csrfToken } = await csrfRes.json();
    const cookieHeader = csrfRes.headers.getSetCookie().map((c) => c.split(';', 1)[0]).join('; ');
    const stHeaders = {
        'content-type': 'application/json',
        'x-csrf-token': csrfToken,
        ...(cookieHeader ? { cookie: cookieHeader } : {}),
    };

    const allCharsRes = await fetch(`${baseUrl}/api/characters/all`, {
        method: 'POST',
        headers: stHeaders,
        body: JSON.stringify({}),
    });
    assert.equal(allCharsRes.ok, true);
    const allCharsPayload = await allCharsRes.json();
    const shallowRegexCard = allCharsPayload.find((c) => c.avatar === regexCardAvatar);
    assert.ok(shallowRegexCard, 'Newly created regex card must appear in /api/characters/all');
    assert.equal(shallowRegexCard.shallow, true, 'Real ST 1.20.1 /api/characters/all must return shallow:true');
    assert.equal(shallowRegexCard.data?.extensions?.regex_scripts, undefined, 'Real ST shallow entry strips regex_scripts');

    // Clear character_allowed_regex in real ST so enable_card_runtime(all: true) must re-authorize from scratch
    const settingsGetRes = await fetch(`${baseUrl}/api/settings/get`, {
        method: 'POST',
        headers: stHeaders,
        body: JSON.stringify({}),
    });
    assert.equal(settingsGetRes.ok, true);
    const settingsEnvelope = await settingsGetRes.json();
    const rawSettings = typeof settingsEnvelope.settings === 'string'
        ? JSON.parse(settingsEnvelope.settings)
        : settingsEnvelope.settings;
    rawSettings.extension_settings = rawSettings.extension_settings || {};
    rawSettings.extension_settings.character_allowed_regex = [];
    const settingsSaveRes = await fetch(`${baseUrl}/api/settings/save`, {
        method: 'POST',
        headers: stHeaders,
        body: JSON.stringify(rawSettings),
    });
    assert.equal(settingsSaveRes.ok, true);

    const enableAllRes = await call('st.character.manage', {
        action: 'enable_card_runtime',
        all: true,
        confirm: true,
    });
    assert.equal(enableAllRes.isError, false, JSON.stringify(enableAllRes.data));
    assert.equal(enableAllRes.data.changed, true, `Expected changed:true on real ST shallow all:true: ${JSON.stringify(enableAllRes.data)}`);
    assert.ok(enableAllRes.data.authorizedCount >= 1, `Expected authorizedCount >= 1: ${JSON.stringify(enableAllRes.data)}`);
    assert.ok(
        enableAllRes.data.authorizedCharacters.some((c) => c.avatar === regexCardAvatar && c.regexAllowed === true),
        `Expected ${regexCardAvatar} in authorizedCharacters: ${JSON.stringify(enableAllRes.data)}`,
    );
    assert.equal(
        enableAllRes.data.authorizedCharacters.some((c) => c.avatar === '沈明澜改.png'),
        false,
        'Plain text card without regex/scripts/external frontend must not be allowlisted',
    );

    const persistedSettings = JSON.parse(await fs.readFile(path.join(userDataRoot, 'settings.json'), 'utf8'));
    assert.ok(
        Array.isArray(persistedSettings.extension_settings?.character_allowed_regex)
        && persistedSettings.extension_settings.character_allowed_regex.includes(regexCardAvatar),
        `Expected ${regexCardAvatar} persisted in settings.json character_allowed_regex`,
    );
    assert.equal(
        persistedSettings.extension_settings.character_allowed_regex.includes('沈明澜改.png'),
        false,
        'Plain text card must not be persisted in character_allowed_regex',
    );

    // === K. Phase 1 Real ST 1.20.1 E2E: 6-plane state radar, scriptCarriers, lossless tuple script patch + chat bookmark preservation, chat switch & reload-rev ===
    const { buildAuthoredCardPng } = await import('../../dist/st/card-authoring.js');
    const longWorkshopCode = `// ST创意工坊真机测试脚本\nconst tag = "ST创意工坊面板";\n${'/* body */\n'.repeat(2000)}`;
    const workshopCardV2 = {
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: {
            name: '工坊实测卡',
            description: '携带二维元组 tavern_helper 脚本的实测角色卡。',
            personality: '从容',
            scenario: '酒馆大厅',
            first_mes: '欢迎回到酒馆。',
            mes_example: '',
            creator_notes: '包含 ST创意工坊 脚本',
            system_prompt: '',
            post_history_instructions: '',
            alternate_greetings: [],
            tags: ['实测'],
            extensions: {
                tavern_helper: [
                    ['scripts', [
                        {
                            type: 'script',
                            value: {
                                id: 'workshop-live-01',
                                name: 'ST创意工坊',
                                enabled: true,
                                content: longWorkshopCode,
                            },
                        },
                    ]],
                    ['variables', { affection: 99, bookmarkSafe: 'keep-me' }],
                ],
                regex_scripts: [
                    {
                        id: 'workshop-rx-01',
                        scriptName: '工坊轻正则',
                        findRegex: '/demo/g',
                        replaceString: 'ok',
                        disabled: false,
                    },
                ],
            },
        },
    };
    const stagedWorkshopPng = path.join(uploadRoot, '工坊实测卡.png');
    await fs.writeFile(stagedWorkshopPng, buildAuthoredCardPng(workshopCardV2));

    const importedWorkshop = await call('st.character.import', { filePath: stagedWorkshopPng });
    assert.equal(importedWorkshop.isError, false, JSON.stringify(importedWorkshop.data));
    const workshopAvatar = importedWorkshop.data.avatar;
    const workshopStem = workshopAvatar.replace(/\.png$/i, '');

    // Seed a secret in secrets.json to verify 0-leak in real ST state-search
    await fs.writeFile(
        path.join(userDataRoot, 'secrets.json'),
        JSON.stringify({ api_key_openai: 'sk-live-st-secret-99999' }),
        'utf8',
    );

    // Seed two real chat histories for this card: 50-turn main chat + 1-turn blank greeting chat
    const workshopChatDir = path.join(userDataRoot, 'chats', workshopStem);
    await fs.mkdir(workshopChatDir, { recursive: true });
    const richChatStem = '2026-12-24@10h00m00s';
    const blankChatStem = '2026-12-25@18h00m00s';
    const richChatBody = [
        JSON.stringify({ user_name: 'User', character_name: '工坊实测卡', create_date: '2026-12-24@10h00m00s' }),
        ...Array.from({ length: 50 }, (_, i) => JSON.stringify({ name: i % 2 === 0 ? '工坊实测卡' : 'User', is_user: i % 2 === 1, mes: `第${i + 1}楼对话` })),
    ].join('\n') + '\n';
    const blankChatBody = [
        JSON.stringify({ user_name: 'User', character_name: '工坊实测卡', create_date: '2026-12-25@18h00m00s' }),
        JSON.stringify({ name: '工坊实测卡', is_user: false, mes: '欢迎回到酒馆。' }),
    ].join('\n') + '\n';
    await fs.writeFile(path.join(workshopChatDir, `${richChatStem}.jsonl`), richChatBody, 'utf8');
    await fs.writeFile(path.join(workshopChatDir, `${blankChatStem}.jsonl`), blankChatBody, 'utf8');

    // Bind richChatStem as initial active chat bookmark
    const bindRich = await call('st.chat.manage', {
        action: 'switch',
        avatar: workshopAvatar,
        chatFile: richChatStem,
    });
    assert.equal(bindRich.isError, false, JSON.stringify(bindRich.data));
    assert.equal(bindRich.data.activeChat, richChatStem);
    assert.equal(bindRich.data.messageCount, 50);

    // 1. st.config.inspect(query) locates the PNG 2D-tuple script & excludes secrets.json
    const radarHit = await call('st.config.inspect', { query: '创意工坊' });
    assert.equal(radarHit.isError, false, JSON.stringify(radarHit.data));
    assert.equal(radarHit.data.mode, 'state-search');
    assert.equal(radarHit.data.secretsExcluded, true);
    assert.ok(
        radarHit.data.matches.some((m) => m.plane === 'character_script' && m.owner === workshopAvatar && m.scriptName === 'ST创意工坊' && m.enabled === true),
        `Expected ST创意工坊 script match in live ST: ${JSON.stringify(radarHit.data)}`,
    );

    const secretProbe = await call('st.config.inspect', { query: 'sk-live-st-secret' });
    assert.equal(secretProbe.isError, false);
    assert.equal(secretProbe.data.totalMatches, 0);

    // 2. st.extension.registry returns scriptCarriers with our card
    const extRegWithCarriers = await call('st.extension.registry', {});
    assert.equal(extRegWithCarriers.isError, false);
    assert.ok(
        extRegWithCarriers.data.scriptCarriers?.characterCarriers?.some((c) => (
            c.avatar === workshopAvatar && c.scripts.some((s) => s.name === 'ST创意工坊' && s.enabled === true)
        )),
        `Expected workshop card in scriptCarriers: ${JSON.stringify(extRegWithCarriers.data.scriptCarriers)}`,
    );

    // 3. st.character.update(characterScriptPatch) disables ST创意工坊 on live ST 1.20.1, preserving 2D tuple, long content, variables, and richChatStem bookmark
    const revBefore = JSON.parse(await fs.readFile(path.join(logsDir, 'mcp-reload-rev.json'), 'utf8')).rev;
    const patchRes = await call('st.character.update', {
        avatar: workshopAvatar,
        characterScriptPatch: [{ name: 'ST创意工坊', enabled: false }],
        characterRegexPatch: [{ scriptName: '工坊轻正则', disabled: true }],
    });
    assert.equal(patchRes.isError, false, JSON.stringify(patchRes.data));
    assert.equal(patchRes.data.reloadRequired, true);
    assert.equal(patchRes.data.preservedChat, richChatStem);
    assert.equal(patchRes.data.characterScriptChanges[0].afterEnabled, false);
    assert.equal(patchRes.data.characterRegexChanges[0].afterDisabled, true);

    const revAfterPatch = JSON.parse(await fs.readFile(path.join(logsDir, 'mcp-reload-rev.json'), 'utf8')).rev;
    assert.ok(revAfterPatch > revBefore, 'mcp-reload-rev.json must advance after st.character.update');

    // Verify raw live ST card readback directly via HTTP
    const liveCardRes = await fetch(`${baseUrl}/api/characters/get`, {
        method: 'POST',
        headers: stHeaders,
        body: JSON.stringify({ avatar_url: workshopAvatar }),
    });
    assert.equal(liveCardRes.ok, true);
    const liveCard = await liveCardRes.json();
    assert.equal(liveCard.chat, richChatStem, 'Live ST card chat bookmark must remain preserved');
    assert.ok(Array.isArray(liveCard.data.extensions.tavern_helper), 'Live ST card must retain 2D tuple tavern_helper structure');
    assert.equal(liveCard.data.extensions.tavern_helper[0][1][0].value.enabled, false);
    assert.equal(liveCard.data.extensions.tavern_helper[0][1][0].value.content, longWorkshopCode);
    assert.deepEqual(liveCard.data.extensions.tavern_helper[1][1], { affection: 99, bookmarkSafe: 'keep-me' });

    // 4. Simulate switching to blank chat, then auto-recover richest chat via st.chat.manage(action='switch')
    const switchToBlank = await call('st.chat.manage', {
        action: 'switch',
        avatar: workshopAvatar,
        chatFile: blankChatStem,
    });
    assert.equal(switchToBlank.isError, false, JSON.stringify(switchToBlank.data));
    assert.equal(switchToBlank.data.activeChat, blankChatStem);

    const autoRecover = await call('st.chat.manage', {
        action: 'switch',
        avatar: workshopAvatar,
    });
    assert.equal(autoRecover.isError, false, JSON.stringify(autoRecover.data));
    assert.equal(autoRecover.data.previousChat, blankChatStem);
    assert.equal(autoRecover.data.activeChat, richChatStem);
    assert.equal(autoRecover.data.messageCount, 50);

    const revAfterSwitch = JSON.parse(await fs.readFile(path.join(logsDir, 'mcp-reload-rev.json'), 'utf8')).rev;
    assert.ok(revAfterSwitch > revAfterPatch, 'mcp-reload-rev.json must advance after st.chat.manage(switch)');

    // 5. Verify nora-mcp-stats.json recorded stateSearchCount and expanded configHelpSuccess
    const liveStats = JSON.parse(await fs.readFile(path.join(logsDir, 'nora-mcp-stats.json'), 'utf8'));
    assert.equal(liveStats.schema, 'nora-mcp-stats/2');
    assert.ok(liveStats.stateSearchCount >= 2, `Expected stateSearchCount >= 2: ${JSON.stringify(liveStats)}`);
    assert.ok(liveStats.configHelpSuccess >= 4, `Expected configHelpSuccess >= 4: ${JSON.stringify(liveStats)}`);

    // === L. ST 1.20.1 US-002 E2E: three-state worldbook characterFilter, customCssEnabled lossless toggle, & vectors.llamacpp_model ===
    const filteredEntry = await call('st.worldbook.entry', {
        action: 'upsert',
        book: '新港灯塔档案',
        comment: '马甲限定暗语',
        key: ['暗语'],
        content: '只有测绘员马甲在沈明澜对话中可见。',
        characterFilter: [
            { type: 'character', name: '沈明澜改.png', state: 'oneOf' },
            { type: 'persona', name: 'user-default.png', state: 'required' },
            { type: 'tag', name: 'tag-spoiler', state: 'excluded' },
        ],
    });
    assert.equal(filteredEntry.isError, false, JSON.stringify(filteredEntry.data));
    assert.deepEqual(filteredEntry.data.entry.characterFilter, [
        { type: 'character', name: '沈明澜改', state: 'oneOf' },
        { type: 'persona', name: 'user-default.png', state: 'required' },
        { type: 'tag', name: 'tag-spoiler', state: 'excluded' },
    ]);

    const wbEntriesView = await call('st.worldbook.inspect', {
        book: '新港灯塔档案',
        entriesOnly: true,
        uid: filteredEntry.data.uid,
    });
    assert.equal(wbEntriesView.isError, false, JSON.stringify(wbEntriesView.data));
    assert.deepEqual(wbEntriesView.data.entries[0].characterFilter, [
        { type: 'character', name: '沈明澜改', state: 'oneOf' },
        { type: 'persona', name: 'user-default.png', state: 'required' },
        { type: 'tag', name: 'tag-spoiler', state: 'excluded' },
    ]);

    const cssSave = await call('st.appearance.update', {
        customCss: '/* nora 1.20.1 css */',
        customCssEnabled: false,
    });
    assert.equal(cssSave.isError, false, JSON.stringify(cssSave.data));
    assert.equal(cssSave.data.changes.custom_css_enabled?.after, false);
    const cssReadback = await call('st.appearance.get', { full: true });
    assert.equal(cssReadback.isError, false, JSON.stringify(cssReadback.data));
    assert.equal(cssReadback.data.appearance.custom_css_enabled, false);
    assert.equal(cssReadback.data.appearance.custom_css, '/* nora 1.20.1 css */');

    const vecLlamacpp = await call('st.vectors.manage', {
        action: 'update_settings',
        patch: { llamacpp_model: 'bge-m3-live' },
    });
    assert.equal(vecLlamacpp.isError, false, JSON.stringify(vecLlamacpp.data));
    const vecReadback = await call('st.vectors.manage', { action: 'get_settings' });
    assert.equal(vecReadback.isError, false, JSON.stringify(vecReadback.data));
    assert.equal(vecReadback.data.settings.llamacpp_model, 'bge-m3-live');
});
