import { describe } from 'node:test';

// Await each domain block so its hooks and global fixtures finish before the next.

// nora-extension-usage.test.mjs
await describe("extension usage", async () => {
    const { default: test } = await import("node:test");
    const { default: assert } = await import("node:assert/strict");
    const { scriptUsage, regexUsage } = await import("../../../native-extensions/nora-ui/extension-usage.js");

    test('script usage respects scope consent, individual switches, parent folders and managed core exclusion', () => {
        const trees = [
            { id: 'nora-mvu-headless-runtime', enabled: true },
            { id: 'a', enabled: true }, { id: 'b', enabled: false },
            { type: 'folder', enabled: false, scripts: [{ id: 'c', enabled: true }] },
            { type: 'folder', enabled: true, scripts: [{ id: 'd', enabled: true }] },
        ];
        assert.deepEqual(scriptUsage({ trees, enabled: true }), { total: 4, enabled: 2 });
        assert.deepEqual(scriptUsage({ trees, enabled: false }), { total: 4, enabled: 0 });
        assert.deepEqual(scriptUsage({ trees }), { total: 4, enabled: 0 });
        assert.deepEqual(scriptUsage({ trees: [trees[0]], enabled: true }), { total: 0, enabled: 0 });
    });

    test('preset, world and global regex permissions count only allowed enabled rules', () => {
        assert.deepEqual(regexUsage([
            { scope: 'character', scripts: [{ disabled: false }], allowed: false },
            { scope: 'preset', scripts: [{ disabled: false }, { disabled: true }], allowed: true },
            { scope: 'global', scripts: [{ disabled: false }], allowed: true },
        ]), { total: 4, enabled: 2 });
        assert.deepEqual(regexUsage([{ scripts: [{}] }]), { total: 1, enabled: 0 });
    });
});

// nora-script-import.test.mjs
await describe("script import", async () => {
    const { default: test } = await import("node:test");
    const { default: assert } = await import("node:assert/strict");
    const { prepareScriptImport } = await import("../public/scripts/nora-controls/script-import.js");

    test('Helper script/folder export keeps code, buttons, data and child states but disables root and replaces IDs', () => {
        let id = 0;
        const child = { type: 'script', id: 'nora-mvu-headless-runtime', enabled: true, name: 'Map', content: 'notExecuted()', info: 'info',
            button: { enabled: false, buttons: [{ name: 'Go', visible: false }] }, data: { a: [1, 2] }, export_with: { data: false, button: true } };
        const input = { type: 'folder', enabled: true, id: 'folder', name: 'Maps', color: '#ffffff', icon: 'fa-map', scripts: [child] };
        const result = prepareScriptImport(input, () => String(++id));
        assert.equal(result.enabled, false);
        assert.equal(result.id, '1');
        assert.equal(result.scripts[0].id, '2');
        assert.equal(result.scripts[0].enabled, true);
        assert.deepEqual(result.scripts[0], { ...child, id: '2' });
        result.scripts[0].data.a.push(3);
        assert.deepEqual(input.scripts[0].data.a, [1, 2]);
        assert.equal(prepareScriptImport(child).enabled, false);
    });

    test('legacy standalone Helper export converts buttons without losing data', () => {
        const result = prepareScriptImport({ name: 'Old', enabled: true, content: 'code', buttons: [{ name: 'Go', visible: true }], data: { x: 2 } });
        assert.equal(result.type, 'script');
        assert.equal(result.enabled, false);
        assert.deepEqual(result.button, { enabled: true, buttons: [{ name: 'Go', visible: true }] });
        assert.deepEqual(result.data, { x: 2 });
    });

    test('malformed files/cards/unsupported trees fail before any write', () => {
        for (const input of [null, [], {}, { spec: 'chara_card_v3', data: {} }, { type: 'script', content: {} },
            { type: 'folder', scripts: [{ type: 'folder', scripts: [] }] },
            { type: 'script', content: 'x', button: { buttons: [null] } },
            { type: 'script', content: 'x', enabled: 'yes' }]) {
            assert.throws(() => prepareScriptImport(input), { code: 'NORA_SCRIPT_IMPORT_INVALID' });
        }
    });
});
