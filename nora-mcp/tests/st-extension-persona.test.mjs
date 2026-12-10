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
        oai_settings: { custom_url: 'https://keep.example/v1' },
        power_user: {
            theme: 'Nora Mobile Comfort',
            personas: { 'default.png': 'Player' },
            persona_descriptions: { 'default.png': { description: 'Starter', position: 0, depth: 2, role: 0, title: '' } },
            default_persona: 'default.png',
        },
        extension_settings: {
            disabledExtensions: ['third-party/community-widget'],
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

    // uninstall MUST hard-block reserved built-in extensions
    for (const reserved of ['JS-Slash-Runner', 'third-party/JS-Slash-Runner', 'ST-Prompt-Template', 'regex']) {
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
