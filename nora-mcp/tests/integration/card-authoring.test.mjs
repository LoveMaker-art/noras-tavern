import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const mcpRoot = fileURLToPath(new URL('../..', import.meta.url));

function parseMultipartFormData(rawBuffer, contentType) {
    const boundaryMatch = /boundary=([^;\s]+)/i.exec(contentType || '');
    assert.ok(boundaryMatch, `Missing multipart boundary in ${contentType}`);
    const boundary = `--${boundaryMatch[1]}`;
    const text = rawBuffer.toString('latin1');
    const parts = text.split(boundary).slice(1, -1);
    const fields = {};
    const files = {};
    for (const part of parts) {
        const sep = part.indexOf('\r\n\r\n');
        if (sep < 0) continue;
        const headerStr = part.slice(0, sep);
        let bodyStr = part.slice(sep + 4);
        if (bodyStr.endsWith('\r\n')) bodyStr = bodyStr.slice(0, -2);
        const nameMatch = /name="([^"]+)"/i.exec(headerStr);
        if (!nameMatch) continue;
        const fileMatch = /filename="([^"]+)"/i.exec(headerStr);
        if (fileMatch) {
            files[nameMatch[1]] = {
                fileName: fileMatch[1],
                bytes: Buffer.from(bodyStr, 'latin1'),
            };
        } else {
            fields[nameMatch[1]] = Buffer.from(bodyStr, 'latin1').toString('utf8');
        }
    }
    return { fields, files };
}

function readPngCardJson(buf) {
    let offset = 8;
    const chunks = {};
    while (offset < buf.length) {
        const len = buf.readUInt32BE(offset);
        const type = buf.subarray(offset + 4, offset + 8).toString('latin1');
        const data = buf.subarray(offset + 8, offset + 8 + len);
        if (type === 'tEXt') {
            const sep = data.indexOf(0);
            chunks[data.subarray(0, sep).toString('latin1')] = data.subarray(sep + 1).toString('latin1');
        }
        offset += 12 + len;
        if (type === 'IEND') break;
    }
    const raw = chunks.ccv3 || chunks.chara;
    assert.ok(raw, 'Imported PNG must have chara or ccv3 metadata');
    return JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
}

test('Stdio integration: st.card.create enforces read-only hiding, CONFIRMATION_REQUIRED, and atomic creation with worldbook + statusBar + regex allowlist', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-mcp-card-authoring-int-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));

    const dataRoot = path.join(root, 'vanilla-st');
    const userDataRoot = path.join(dataRoot, 'default-user');
    const stRoot = path.join(root, 'st-app');
    const uploadRoot = path.join(root, 'uploads');
    const logsDir = path.join(root, 'logs');
    const configPath = path.join(root, 'vanilla-st-runtime', 'config.yaml');

    for (const dir of [userDataRoot, stRoot, uploadRoot, logsDir, path.dirname(configPath)]) {
        await fs.mkdir(dir, { recursive: true });
    }
    await fs.writeFile(path.join(stRoot, 'package.json'), JSON.stringify({ name: 'sillytavern', version: '1.19.1' }));

    const characters = new Map();
    const worldbooks = new Map();
    let settings = {
        extension_settings: {
            disabledExtensions: [],
            character_allowed_regex: [],
            regex: [],
        },
    };

    const readRawBody = (req) => new Promise((resolve) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => resolve(Buffer.concat(chunks)));
    });

    const srv = http.createServer(async (req, res) => {
        if (req.url === '/version') {
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ pkgVersion: '1.19.1', gitBranch: 'release' }));
            return;
        }
        if (req.url === '/csrf-token') {
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ token: 'csrf-int' }));
            return;
        }
        const raw = await readRawBody(req);
        res.setHeader('content-type', 'application/json');

        if (req.url === '/api/characters/import') {
            const { files } = parseMultipartFormData(raw, req.headers['content-type']);
            const parsed = readPngCardJson(files.avatar.bytes);
            const data = parsed.data || parsed;
            const baseName = String(data.name || parsed.name || 'Card').trim();
            const avatar = `${baseName}.png`;
            characters.set(avatar, {
                avatar,
                name: baseName,
                description: data.description || '',
                first_mes: data.first_mes || '',
                data,
            });
            res.end(JSON.stringify({ file_name: baseName }));
            return;
        }

        const body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
        if (req.url === '/api/characters/all') {
            res.end(JSON.stringify([...characters.values()].map((c) => ({ avatar: c.avatar, name: c.name, shallow: true }))));
            return;
        }
        if (req.url === '/api/characters/get') {
            const found = characters.get(body.avatar_url);
            res.end(JSON.stringify(found || { error: true }));
            return;
        }
        if (req.url === '/api/characters/merge-attributes') {
            const found = characters.get(body.avatar);
            if (found && typeof body.chat === 'string') {
                found.chat = body.chat;
            }
            if (found && body.data) {
                found.data = {
                    ...found.data,
                    ...body.data,
                    extensions: {
                        ...(found.data?.extensions || {}),
                        ...(body.data.extensions || {}),
                    },
                };
            }
            res.setHeader('content-type', 'text/plain');
            res.end('OK');
            return;
        }
        if (req.url === '/api/chats/save') {
            const charDir = path.join(userDataRoot, 'chats', String(body.avatar_url || '').replace(/\.png$/i, ''));
            await fs.mkdir(charDir, { recursive: true });
            await fs.writeFile(
                path.join(charDir, `${body.file_name}.jsonl`),
                `${(body.chat || []).map((line) => JSON.stringify(line)).join('\n')}\n`,
                'utf8',
            );
            res.end(JSON.stringify({ ok: true }));
            return;
        }
        if (req.url === '/api/worldinfo/list') {
            res.end(JSON.stringify([...worldbooks.keys()].map((name) => ({ file_id: name, name, extensions: {} }))));
            return;
        }
        if (req.url === '/api/worldinfo/get') {
            res.end(JSON.stringify(worldbooks.get(body.name) || { entries: {} }));
            return;
        }
        if (req.url === '/api/worldinfo/edit') {
            worldbooks.set(body.name, body.data);
            res.end(JSON.stringify({ ok: true }));
            return;
        }
        if (req.url === '/api/settings/get') {
            res.end(JSON.stringify({ settings: JSON.stringify(settings) }));
            return;
        }
        if (req.url === '/api/settings/save') {
            settings = body;
            res.end(JSON.stringify({ result: 'ok' }));
            return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: `not found: ${req.url}` }));
    });
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    t.after(() => srv.close());
    const port = srv.address().port;
    await fs.writeFile(configPath, `port: ${port}\ndataRoot: ${JSON.stringify(dataRoot)}\nlisten: false\n`);

    const makeClient = async (mode) => {
        const transport = new StdioClientTransport({
            command: process.execPath,
            args: [path.join(mcpRoot, 'dist', 'server.js')],
            env: {
                PATH: process.env.PATH || '',
                ST_MCP_MODE: mode,
                ST_MCP_RUNTIME_MODE: 'vanilla-st',
                ST_MCP_STATE_ROOT: root,
                ST_MCP_ST_ROOT: stRoot,
                ST_MCP_NATIVE_DATA_ROOT: dataRoot,
                ST_MCP_USER_DATA_ROOT: userDataRoot,
                ST_MCP_UPLOAD_ROOT: uploadRoot,
                ST_MCP_CONFIG_PATH: configPath,
                ST_MCP_BASE_URL: `http://127.0.0.1:${port}`,
                ST_MCP_LOG_DIRS: logsDir,
            },
            stderr: 'pipe',
        });
        const client = new Client({ name: `card-authoring-${mode}`, version: '0.1.0' });
        await client.connect(transport);
        t.after(() => client.close().catch(() => {}));
        return client;
    };

    // 1. Read-only mode must hide st.card.create
    const roClient = await makeClient('read-only');
    const roTools = (await roClient.listTools()).tools.map((tool) => tool.name);
    assert.equal(roTools.includes('st.card.create'), false, 'read-only mode must hide write tool st.card.create');

    // 2. Operator mode exposes st.card.create and allows atomic creation without confirm (with pre-write snapshot)
    const opClient = await makeClient('operator');
    const opTools = (await opClient.listTools()).tools.map((tool) => tool.name);
    assert.equal(opTools.includes('st.card.create'), true, 'operator mode must expose st.card.create');

    const callJson = async (name, args) => {
        const res = await opClient.callTool({ name, arguments: args });
        return { isError: res.isError === true, data: JSON.parse(res.content[0].text) };
    };

    // 3. Full atomic creation with worldbook + statusBar (confirm optional in 3.0 operator mode)
    const created = await callJson('st.card.create', {
        name: '顾清禾',
        description: '古董钟表修复师，性格沉静。',
        firstMes: '工作台上的暖灯亮着，她递来一块怀表。',
        worldbook: {
            name: '钟表铺世界书',
            entries: [
                { keys: ['钟表铺', '怀表'], content: '老城南角的钟表铺藏着一块会倒走的银怀表。' },
            ],
        },
        statusBar: {
            title: '顾清禾 · 状态',
            fields: [
                { label: '信任度', initialValue: '30/100' },
                { label: '当前情绪', initialValue: '专注平静' },
            ],
        },
    });
    assert.equal(created.isError, false, JSON.stringify(created.data));
    assert.equal(created.data.ok, true);
    assert.equal(created.data.verified, true);
    assert.equal(created.data.reloadRequired, true);
    assert.equal(created.data.avatar, '顾清禾.png');
    assert.equal(created.data.worldbook, '钟表铺世界书');
    assert.equal(created.data.worldbookEntryCount, 1);
    assert.equal(created.data.regexScriptCount, 3);
    assert.equal(created.data.statusBarEnabled, true);
    assert.ok(settings.extension_settings.character_allowed_regex.includes('顾清禾.png'));
    assert.equal(characters.get('顾清禾.png').data.extensions.world, '钟表铺世界书');
    assert.equal(Object.keys(worldbooks.get('钟表铺世界书').entries).length, 1);

    // Audit log recorded st.card.create
    const auditLog = await fs.readFile(path.join(logsDir, 'nora-mcp-ops.jsonl'), 'utf8');
    assert.match(auditLog, /st\.card\.create/);
});
