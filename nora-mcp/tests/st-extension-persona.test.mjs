import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { StExtensionPersonaPlane } from '../dist/st/extension-persona-plane.js';

async function createExtPersonaMock(t) {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-ext-persona-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'default-user');
    const hermesHome = path.join(root, 'hermes');
    const stRoot = path.join(root, 'st-app');
    await fs.mkdir(path.join(userDataRoot, 'extensions', 'community-widget'), { recursive: true });
    await fs.mkdir(path.join(userDataRoot, 'extensions', 'JS-Slash-Runner'), { recursive: true });
    await fs.mkdir(path.join(userDataRoot, 'User Avatars'), { recursive: true });
    await fs.mkdir(hermesHome, { recursive: true });
    await fs.mkdir(stRoot, { recursive: true });

    await fs.writeFile(
        path.join(userDataRoot, 'extensions', 'community-widget', 'manifest.json'),
        JSON.stringify({ display_name: 'Community Widget', version: '1.0.0', js: 'index.js' }),
    );
    await fs.writeFile(
        path.join(userDataRoot, 'extensions', 'JS-Slash-Runner', 'manifest.json'),
        JSON.stringify({ display_name: 'JS-Slash-Runner', version: '2.0.0', js: 'index.js' }),
    );
    await fs.writeFile(path.join(hermesHome, 'SOUL.md'), '# Untouched Nora SOUL\n');
    await fs.writeFile(path.join(userDataRoot, 'User Avatars', 'adventurer.png'), Buffer.from([137, 80, 78, 71]));

    let settings = {
        user_avatar: 'default.png',
        username: 'Player',
        oai_settings: { custom_url: 'https://keep.example/v1' },
        power_user: {
            theme: 'Nora Mobile Comfort',
            personas: { 'default.png': 'Player' },
            persona_descriptions: { 'default.png': { description: 'Starter', position: 0, depth: 2, role: 0, title: '' } },
            default_persona: 'default.png',
            persona_description: 'Starter',
            persona_description_position: 0,
            persona_description_depth: 2,
            persona_description_role: 0,
            persona_description_lorebook: '',
        },
        extension_settings: {
            disabledExtensions: ['third-party/community-widget'],
            mvu_settings: {
                '更新方式': '额外模型解析',
                '额外模型解析配置': {
                    '模型名称': 'gpt-4o',
                    '最大回复token数': 4096,
                    '温度': 0.7,
                },
                tags: ['a', 'b'],
            },
            quickReplyV2: {
                isEnabled: true,
                config: {
                    isPopout: false,
                    setList: [{ set: 'Default', isVisible: true }],
                },
            },
            community_widget: {
                theme: 'dark',
                maxItems: 5,
                author: 'Community Dev',
                authors_note: 'Keep short',
                max_tokens: 1024,
                token_budget: 2048,
                hotkey: 'Ctrl+Shift+K',
                keywords: ['magic', 'lore'],
                keysecondary: ['tower'],
                apiKey: 'sk-should-be-stripped',
                nested: {
                    authToken: 'secret-token',
                    safeFlag: true,
                },
            },
        },
    };

    const http = {
        async get() { throw new Error('unexpected GET'); },
        async download() { throw new Error('unexpected download'); },
        async post(route, body) {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') {
                settings = structuredClone(body);
                return { result: 'ok' };
            }
            throw new Error(`unexpected POST ${route}`);
        },
    };

    return { root, userDataRoot, hermesHome, stRoot, http, getSettings: () => settings };
}

test('Extension update, uninstall (protects reserved built-ins), and credential-safe settings_get/update enforce guardrails', async t => {
    const mock = await createExtPersonaMock(t);
    let pulledDir = null;
    const plane = new StExtensionPersonaPlane(
        { userDataRoot: mock.userDataRoot, stRoot: mock.stRoot, gitTimeoutMs: 60000 },
        mock.http,
        {
            gitPullFn: async (dir) => {
                pulledDir = dir;
                await fs.writeFile(
                    path.join(dir, 'manifest.json'),
                    JSON.stringify({ display_name: 'Community Widget', version: '1.1.0', js: 'index.js' }),
                );
                return 'Updating abc..def';
            },
        },
    );

    // Extension update with isolated pull + manifest re-validation
    const updated = await plane.updateExtension({ extensionName: 'third-party/community-widget', confirm: true });
    assert.equal(updated.ok, true);
    assert.equal(updated.updated, true);
    assert.equal(updated.version, '1.1.0');
    assert.equal(pulledDir, path.join(mock.userDataRoot, 'extensions', 'community-widget'));

    // settings_get recursively strips sensitive keys (key/token/secret/password/auth)
    // while preserving legitimate non-secret LLM/ST fields (author, authors_note, max_tokens, token_budget, hotkey, keywords, keysecondary)
    const got = await plane.getExtensionSettings({ extensionKey: 'community_widget' });
    assert.equal(got.ok, true);
    assert.equal(got.settings.theme, 'dark');
    assert.equal(got.settings.author, 'Community Dev');
    assert.equal(got.settings.authors_note, 'Keep short');
    assert.equal(got.settings.max_tokens, 1024);
    assert.equal(got.settings.token_budget, 2048);
    assert.equal(got.settings.hotkey, 'Ctrl+Shift+K');
    assert.deepEqual(got.settings.keywords, ['magic', 'lore']);
    assert.deepEqual(got.settings.keysecondary, ['tower']);
    assert.equal(got.settings.nested.safeFlag, true);
    assert.equal('apiKey' in got.settings, false);
    assert.equal('authToken' in got.settings.nested, false);
    assert.ok(got.redactedKeys.includes('apiKey'));
    assert.ok(got.redactedKeys.includes('nested.authToken'));

    // settings_update hard-rejects sensitive keys AND secret-shaped values AND disabledExtensions
    await assert.rejects(
        plane.updateExtensionSettings({ extensionKey: 'community_widget', patch: { nested: { secretKey: 'abc' } }, confirm: true }),
        { code: 'NORA_SENSITIVE_FIELD_DENIED' },
    );
    await assert.rejects(
        plane.updateExtensionSettings({ extensionKey: 'community_widget', patch: { auth: 'basic' }, confirm: true }),
        { code: 'NORA_SENSITIVE_FIELD_DENIED' },
    );
    await assert.rejects(
        plane.updateExtensionSettings({ extensionKey: 'community_widget', patch: { note: 'Bearer super-secret' }, confirm: true }),
        { code: 'NORA_SENSITIVE_FIELD_DENIED' },
    );
    await assert.rejects(
        plane.updateExtensionSettings({ extensionKey: 'disabledExtensions', patch: { a: 1 }, confirm: true }),
        { code: 'NORA_EXTENSION_SETTINGS_RESERVED' },
    );

    // Safe settings_update merges legitimate non-secret fields cleanly without clobbering unrelated settings
    const patched = await plane.updateExtensionSettings({
        extensionKey: 'community_widget',
        patch: { maxItems: 12, showBadge: true, authors_note: 'Updated note', token_budget: 4096, hotkey: 'Alt+K', keywords: ['hero'] },
        confirm: true,
    });
    assert.equal(patched.ok, true);
    assert.equal(mock.getSettings().extension_settings.community_widget.maxItems, 12);
    assert.equal(mock.getSettings().extension_settings.community_widget.theme, 'dark');
    assert.equal(mock.getSettings().extension_settings.community_widget.authors_note, 'Updated note');
    assert.equal(mock.getSettings().extension_settings.community_widget.token_budget, 4096);
    assert.equal(mock.getSettings().extension_settings.community_widget.hotkey, 'Alt+K');

    // uninstall MUST hard-block reserved built-in extensions (including advanced-preset)
    for (const reserved of ['JS-Slash-Runner', 'third-party/JS-Slash-Runner', 'ST-Prompt-Template', 'advanced-preset', 'third-party/advanced-preset', 'regex']) {
        await assert.rejects(
            plane.uninstallExtension({ extensionName: reserved, confirm: true }),
            { code: 'NORA_EXTENSION_RESERVED_NAME' },
        );
    }

    // uninstall third-party extension deletes dir AND cleans disabledExtensions
    const uninstalled = await plane.uninstallExtension({ extensionName: 'community-widget', confirm: true });
    assert.equal(uninstalled.ok, true);
    assert.equal(uninstalled.uninstalled, true);
    assert.equal(await fs.access(path.join(mock.userDataRoot, 'extensions', 'community-widget')).then(() => true, () => false), false);
    assert.equal(mock.getSettings().extension_settings.disabledExtensions.includes('third-party/community-widget'), false);
});

test('User Persona list/upsert/delete manage power_user personas and stay 100% isolated from Nora SOUL.md', async t => {
    const mock = await createExtPersonaMock(t);
    const plane = new StExtensionPersonaPlane(
        { userDataRoot: mock.userDataRoot, stRoot: mock.stRoot, gitTimeoutMs: 60000 },
        mock.http,
    );

    const before = await plane.listUserPersonas();
    assert.equal(before.ok, true);
    assert.equal(before.defaultPersona, 'default.png');
    assert.equal(before.personas.length, 1);

    const upserted = await plane.upsertUserPersona({
        avatarId: 'adventurer.png',
        name: 'Lin',
        description: 'A wandering chronicler.',
        title: 'Traveler',
        position: 0,
        depth: 2,
        role: 0,
        connections: [{ type: 'character', id: 'Alice.png' }],
        setDefault: true,
        confirm: true,
    });
    assert.equal(upserted.ok, true);
    assert.equal(upserted.isDefault, true);
    assert.equal(mock.getSettings().power_user.default_persona, 'adventurer.png');
    assert.equal(mock.getSettings().power_user.personas['adventurer.png'], 'Lin');
    assert.equal(mock.getSettings().power_user.theme, 'Nora Mobile Comfort');
    assert.equal(mock.getSettings().oai_settings.custom_url, 'https://keep.example/v1');

    const deleted = await plane.deleteUserPersona({ avatarId: 'adventurer.png', confirm: true });
    assert.equal(deleted.ok, true);
    assert.equal(deleted.deleted, true);
    assert.equal('adventurer.png' in mock.getSettings().power_user.personas, false);
    assert.equal(mock.getSettings().power_user.default_persona, null);

    // SOUL.md is byte-for-byte untouched
    assert.equal(await fs.readFile(path.join(mock.hermesHome, 'SOUL.md'), 'utf8'), '# Untouched Nora SOUL\n');
});

test('Regression: st.extension.settings_update performs plain-object deep merge preserving sibling nested keys and arrays', async t => {
    const mock = await createExtPersonaMock(t);
    const plane = new StExtensionPersonaPlane(
        { userDataRoot: mock.userDataRoot, stRoot: mock.stRoot, gitTimeoutMs: 60000 },
        mock.http,
    );

    // Patching one nested key in mvu_settings must preserve sibling nested keys and keep arrays as arrays
    const mvuPatched = await plane.updateExtensionSettings({
        extensionKey: 'mvu_settings',
        patch: {
            '额外模型解析配置': { '温度': 0.35 },
            tags: ['x', 'y', 'z'],
        },
        confirm: true,
    });
    assert.equal(mvuPatched.ok, true);
    const mvuAfter = mock.getSettings().extension_settings.mvu_settings;
    assert.equal(mvuAfter['更新方式'], '额外模型解析');
    assert.equal(mvuAfter['额外模型解析配置']['模型名称'], 'gpt-4o');
    assert.equal(mvuAfter['额外模型解析配置']['最大回复token数'], 4096);
    assert.equal(mvuAfter['额外模型解析配置']['温度'], 0.35);
    assert.equal(Array.isArray(mvuAfter.tags), true);
    assert.deepEqual(mvuAfter.tags, ['x', 'y', 'z']);

    // Patching nested quickReplyV2.config must preserve config.setList array verbatim
    const qrPatched = await plane.updateExtensionSettings({
        extensionKey: 'quickReplyV2',
        patch: { config: { isPopout: true } },
        confirm: true,
    });
    assert.equal(qrPatched.ok, true);
    const qrAfter = mock.getSettings().extension_settings.quickReplyV2;
    assert.equal(qrAfter.isEnabled, true);
    assert.equal(qrAfter.config.isPopout, true);
    assert.equal(Array.isArray(qrAfter.config.setList), true);
    assert.deepEqual(qrAfter.config.setList, [{ set: 'Default', isVisible: true }]);
});

test('Regression: User Persona upsert syncs runtime fields & creates missing avatar file; delete removes exclusive avatar file safely', async t => {
    const mock = await createExtPersonaMock(t);
    await fs.writeFile(path.join(mock.userDataRoot, 'User Avatars', 'user-default.png'), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const plane = new StExtensionPersonaPlane(
        { userDataRoot: mock.userDataRoot, stRoot: mock.stRoot, gitTimeoutMs: 60000 },
        mock.http,
    );

    // Upsert new persona with setDefault: true -> syncs user_avatar, username, power_user.persona_description* AND creates avatar file
    const created = await plane.upsertUserPersona({
        avatarId: 'wanderer.png',
        name: 'Kael',
        description: 'A quiet cartographer.',
        position: 9,
        depth: 3,
        role: 1,
        lorebook: 'KaelLore',
        setDefault: true,
        confirm: true,
    });
    assert.equal(created.ok, true);
    assert.equal(mock.getSettings().user_avatar, 'wanderer.png');
    assert.equal(mock.getSettings().username, 'Kael');
    assert.equal(mock.getSettings().power_user.persona_description, 'A quiet cartographer.');
    assert.equal(mock.getSettings().power_user.persona_description_position, 9);
    assert.equal(mock.getSettings().power_user.persona_description_depth, 3);
    assert.equal(mock.getSettings().power_user.persona_description_role, 1);
    assert.equal(mock.getSettings().power_user.persona_description_lorebook, 'KaelLore');
    const avatarStat = await fs.stat(path.join(mock.userDataRoot, 'User Avatars', 'wanderer.png'));
    assert.ok(avatarStat.isFile() && avatarStat.size > 0);

    // Updating the active persona without setDefault still syncs runtime fields
    await plane.upsertUserPersona({
        avatarId: 'wanderer.png',
        name: 'Kael II',
        description: 'Veteran cartographer.',
        confirm: true,
    });
    assert.equal(mock.getSettings().username, 'Kael II');
    assert.equal(mock.getSettings().power_user.persona_description, 'Veteran cartographer.');

    // Upserting a non-default, non-current persona does NOT overwrite active runtime persona
    await plane.upsertUserPersona({
        avatarId: 'side-alt.png',
        name: 'Alt',
        description: 'Alt desc',
        confirm: true,
    });
    assert.equal(mock.getSettings().user_avatar, 'wanderer.png');
    assert.equal(mock.getSettings().username, 'Kael II');
    assert.equal(mock.getSettings().power_user.persona_description, 'Veteran cartographer.');

    // Deleting exclusive persona removes its avatar file on disk to prevent ST resurrecting [Unnamed Persona]
    const deleted = await plane.deleteUserPersona({ avatarId: 'wanderer.png', confirm: true });
    assert.equal(deleted.ok, true);
    assert.equal(await fs.access(path.join(mock.userDataRoot, 'User Avatars', 'wanderer.png')).then(() => true, () => false), false);
    assert.notEqual(mock.getSettings().user_avatar, 'wanderer.png');

    // Deleting user-default.png persona must NEVER delete protected built-in user-default.png image file
    await plane.upsertUserPersona({ avatarId: 'user-default.png', name: 'DefaultUser', confirm: true });
    await plane.deleteUserPersona({ avatarId: 'user-default.png', confirm: true });
    assert.equal(await fs.access(path.join(mock.userDataRoot, 'User Avatars', 'user-default.png')).then(() => true, () => false), true);
});
