import { describe } from 'node:test';

// Await each domain block so its hooks and global fixtures finish before the next.

// nora-i18n.test.mjs
await describe("i18n", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: path } = await import("node:path");
    const { default: vm } = await import("node:vm");
    const { spawnSync } = await import("node:child_process");
    const { fileURLToPath } = await import("node:url");
    const { createRequire } = await import("node:module");
    const { default: test } = await import("node:test");
    const { english } = await import("../public/scripts/nora-i18n/strings.js");
    const { resolveNoraLocale, resolveExtensionLocale } = await import("../public/scripts/nora-i18n/locale.js");
    const { NORA_ASSET_NAMESPACE, renderNoraIndex } = await import("../src/nora-static-assets.js");
    const { renderLocaleBootstrap } = await import("../src/nora-locale-bootstrap.js");

    const root = fileURLToPath(new URL('../', import.meta.url));
    const require = createRequire(import.meta.url);
    const { parse } = require('acorn');

    function runPage(locale, code) {
        const result = spawnSync(process.execPath, ['--input-type=module', '-e', `globalThis.__NORA_LOCALE__ = ${JSON.stringify(locale)};\n${code}`], { cwd: root, encoding: 'utf8' });
        assert.equal(result.status, 0, result.stderr);
        return JSON.parse(result.stdout);
    }

    test('page lang takes precedence; browser fallback is deterministic without storage', () => {
        assert.equal(resolveNoraLocale('?lang=en-US', 'zh-CN'), 'en');
        assert.equal(resolveNoraLocale('?lang=zh_Hant', 'en'), 'zh-cn');
        assert.equal(resolveNoraLocale('', 'zh-CN'), 'zh-cn');
        assert.equal(resolveNoraLocale('?lang=ja', 'zh-CN'), 'en');
        assert.equal(resolveNoraLocale('?lang=', 'en-GB'), 'en');
    });

    test('extension locale uses exact matches before valid base-language aliases', () => {
        assert.equal(resolveExtensionLocale({ en: 'en.json' }, 'en-US'), 'en');
        assert.equal(resolveExtensionLocale({ en: 'base', 'en-US': 'exact' }, 'en-US'), 'en-US');
        assert.equal(resolveExtensionLocale({ 'zh-CN': 'zh.json' }, 'zh-Hans'), 'zh-CN');
        assert.equal(resolveExtensionLocale({ en: 'en.json' }, 'zh-cn'), undefined);
    });

    test('catalog keeps every indexed parameter intact', () => {
        const parameters = s => [...s.matchAll(/\$\{(\d+)\}/g)].map(m=>m[1]).sort();
        for (const [source, translated] of Object.entries(english)) {
            assert.deepEqual(parameters(translated), parameters(source), source);
            assert.ok(translated.trim(), source);
        }
    });

    test('all explicit Nora translation calls and templates have English entries', () => {
        const directory = path.resolve(root, '../../native-extensions/nora-ui');
        let calls = 0;
        for (const file of fs.readdirSync(directory).filter(f=>f.endsWith('.js'))) {
            const source = fs.readFileSync(path.join(directory,file),'utf8');
            const tree = parse(source,{ecmaVersion:'latest',sourceType:'module'});
            const local = {};
            const objects = new Map();
            const registrations = [];
            const collect = node => {
                if (!node || typeof node !== 'object') return;
                if (node.type === 'VariableDeclarator' && node.init?.type === 'ObjectExpression') objects.set(node.id.name, node.init);
                if (node.type === 'CallExpression' && node.callee.name === 'addLocaleData' && node.arguments[0]?.value === 'en') registrations.push(node.arguments[1]?.name);
                for (const value of Object.values(node)) {
                    if (Array.isArray(value)) value.forEach(collect);
                    else if (value && typeof value === 'object') collect(value);
                }
            };
            collect(tree);
            for (const name of registrations) for (const property of objects.get(name)?.properties || []) {
                const key = property.key.value, value = property.value.value;
                assert.equal(typeof value, 'string', `${file}: local translation must be a string`);
                assert.deepEqual([...value.matchAll(/\$\{\d+\}/g)].map(m => m[0]).sort(), [...key.matchAll(/\$\{\d+\}/g)].map(m => m[0]).sort(), key);
                local[key] = value;
            }
            const visit = (node) => {
                if (!node || typeof node !== 'object') return;
                let key;
                if (node.type === 'CallExpression' && node.callee.name === 'tr') key = node.arguments[0]?.value;
                if (node.type === 'TaggedTemplateExpression' && node.tag.name === 't') key = node.quasi.quasis.map((q,i)=>q.value.cooked+(i<node.quasi.expressions.length?'${'+i+'}':'')).join('');
                if (key !== undefined) { calls++; assert.ok(Object.hasOwn(english,key) || Object.hasOwn(local,key), `${file}: ${key}`); }
                for (const [k,v] of Object.entries(node)) if (!['start','end'].includes(k)) {
                    if (Array.isArray(v)) v.forEach(visit); else if (v && typeof v === 'object') visit(v);
                }
            };
            visit(tree);
        }
        assert.ok(calls > 300);
    });

    test('lazy backup and deletion dictionaries translate indexed templates at runtime', () => {
        const result = runPage('en', `
        const { t, translate } = await import('./public/scripts/nora-i18n/core.js');
        const { createBackupController } = await import('../../native-extensions/nora-ui/backup-controller.js');
        createBackupController({});
        const { createLedgerSettingsController } = await import('../../native-extensions/nora-ui/ledger-settings-controller.js');
        createLedgerSettingsController({});
        const { createStoryPreferenceSettings } = await import('../../native-extensions/nora-ui/story-profile-controller.js');
        createStoryPreferenceSettings({});
        const { createWorldController } = await import('../../native-extensions/nora-ui/world-controller.js');
        let notice;
        const worlds = createWorldController({ store: { read: () => ({ worldModels: [{ id: 'fixture' }] }) },
            worldRuntime: { previewWorldDeletion: async () => { throw new Error('fixture'); } },
            normalizeError: e => e.message, showToast: text => { notice = text; } });
        await worlds.deleteWorld('fixture');
        console.log(JSON.stringify([translate('时间未知'), t(['删除所选（', '）'], 2), notice,
            translate('已整理，待续写采用'), translate('已用于续写'), translate('记忆覆盖'),
            translate('已关闭自动整理，已有档案保留。')]));
    `);
        assert.deepEqual(result, ['Unknown time', 'Delete selected (2)', 'Unable to inspect deletion scope: fixture',
            'Prepared; awaiting continuation', 'Used for continuation', 'Memory coverage',
            'Automatic reviews are off. Existing archives are preserved.']);
    });

    test('early shell and module use the same language, no unresolved bootstrap token', () => {
        const template = fs.readFileSync(path.join(root,'public/index.html'),'utf8');
        const namespace = name => ({ name, release: '1'.repeat(32), fullDigest: '1'.repeat(64), files: {} });
        const manifest = {
            schemaVersion: 3,
            release: '0'.repeat(32),
            namespaces: Object.fromEntries(Object.values(NORA_ASSET_NAMESPACE).map(name => [name, namespace(name)])),
            extensions: {},
        };
        assert.ok(!renderNoraIndex(template, manifest).includes('{{NORA_LOCALE_BOOTSTRAP}}'));
        for (const [lang, browser, expected] of [['en','zh-CN','Your story is about to begin'],['zh','en-US','故事即将开始']]) {
            const context = { URLSearchParams, location:{search:'?lang='+lang}, navigator:{language:browser}, document:{documentElement:{}} };
            vm.runInNewContext(renderLocaleBootstrap(template),context);
            assert.equal(context.__NORA_TRANSLATE_EARLY__('故事即将开始'),expected);
            assert.equal(context.document.documentElement.lang,resolveNoraLocale('?lang='+lang,browser));
        }
    });

    test('ST and bundled Nora share registry; plugins cannot override reserved labels', () => {
        const result = runPage('en', `
        const a = await import('./public/scripts/nora-i18n/core.js');
        const b = await import('./public/scripts/nora-i18n/core.js?second-module-identity');
        a.addLocaleData('en', {'插件提示':'Plugin notice', '发送':'Wrong'});
        a.addLocaleData('zh-cn', {'插件提示':'Wrong locale'});
        console.log(JSON.stringify({same:a.localeData===b.localeData, label:b.translate('发送'), plugin:b.translate('插件提示'), message:a.t(['删除“','”？'], '中文角色'), raw:a.translate('用户自己的中文')}));
    `);
        assert.deepEqual(result,{same:true,label:'Send',plugin:'Plugin notice',message:'Delete “中文角色”?',raw:'用户自己的中文'});
    });

    test('MVU source selection is unchanged by language and preserves provider names', () => {
        for (const lang of ['zh-cn','en']) {
            const result = runPage(lang, `
            const {renderMvuModelSection} = await import('../../native-extensions/nora-ui/model-controller.js');
            const {projectTextModelDisplay} = await import('../../native-extensions/nora-ui/model-display.js');
            const html = renderMvuModelSection({supported:true,enabled:true,initialized:true,variableModel:'自定义',variableModelName:'中文模型'}, String);
            console.log(JSON.stringify({html,empty:projectTextModelDisplay().label}));
        `);
            assert.match(result.html,/class="active" data-mvu-source="independent"/);
            assert.match(result.html,/>中文模型</);
            assert.equal(result.empty, lang==='en'?'No model configured':'尚未配置模型');
        }
    });

    test('message format markers and card/user content remain unchanged', () => {
        const code = `
        const {getFormatEdit} = await import('../../native-extensions/nora-ui/composer-format-controller.js');
        console.log(JSON.stringify(['dialogue','action','emphasis'].map(mode=>getFormatEdit('中文对白',0,4,mode))));
    `;
        assert.deepEqual(runPage('en',code),runPage('zh-cn',code));
    });

    test('entry registration translates retained ST popup defaults even after prelude initialization', () => {
        const result = runPage('zh-cn', `
        const fs = await import('node:fs');
        const {setLocaleData} = await import('./public/scripts/nora-i18n/core.js');
        const {applyNoraLocale} = await import('./public/scripts/nora-i18n/dom.js');
        const attrs = {'data-i18n':'[popup-button-save]popup-button-save','popup-button-save':'Save'};
        const node = {getAttribute:key=>attrs[key],setAttribute:(key,value)=>attrs[key]=value};
        const queries=[];
        const doc={documentElement:{},querySelectorAll:selector=>{queries.push(selector);return selector.endsWith('template')?[]:[node];}};
        applyNoraLocale(doc);
        const before=attrs['popup-button-save'];
        setLocaleData(JSON.parse(fs.readFileSync('public/locales/zh-cn.json','utf8')));
        applyNoraLocale(doc);
        console.log(JSON.stringify({before,after:attrs['popup-button-save'],queries,lang:doc.documentElement.lang}));
    `);
        assert.equal(result.before,'Save');
        assert.equal(result.after,'保存');
        assert.equal(result.lang,'zh-cn');
        assert.ok(result.queries.every(selector=>selector.startsWith('[name="templatesAndPopupsWrapper"]')));
    });

    test('ST template interpolation preserves undefined handling and does not reinterpret values', () => {
        const result = runPage('en', `
        const {t} = await import('./public/scripts/nora-i18n/core.js');
        console.log(JSON.stringify([t(['A','B'],undefined),t(['X','Y'],null),t(['Value: ',''],'$&') ]));
    `);
        assert.deepEqual(result,['AB','XnullY','Value: $&']);
    });
});

// nora-compatibility-locale.test.mjs
await describe("compatibility locale", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: test } = await import("node:test");

    function installDom() {
        globalThis.document = {
            body: { classList: { contains: () => true } },
            documentElement: { lang: '' },
            querySelectorAll: () => [],
        };
        globalThis.location = { search: '' };
        Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'zh-CN' } });
        globalThis.__NORA_LOCALE__ = 'zh-cn';
    }

    test('loads the full ST dictionary as a low-priority compatibility resource', async () => {
        installDom();
        const requests = [];
        globalThis.__NORA_ASSET_URL__ = path => `/assets/release/${path}`;
        const { loadCompatibilityLocale } = await import(`../public/scripts/nora-i18n/compatibility-locale.js?test=${Date.now()}`);

        const loaded = await loadCompatibilityLocale({
            fetchImpl: async (url, options) => {
                requests.push({ url, options });
                return { ok: true, json: async () => ({ Save: '保存' }) };
            },
        });

        assert.equal(loaded, true);
        assert.deepEqual(requests, [{
            url: '/assets/release/locales/zh-cn.json',
            options: { cache: 'force-cache', credentials: 'same-origin', priority: 'low' },
        }]);
    });
});
