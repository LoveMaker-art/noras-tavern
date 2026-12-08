import { describe } from 'node:test';

// Await each domain block so its hooks and global fixtures finish before the next.

// nora-profile-process.test.mjs
await describe("profile process", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { EventEmitter } = await import("node:events");
    const { PassThrough } = await import("node:stream");
    const { default: test } = await import("node:test");

    function fixture() {
        const source = fs.readFileSync(new URL('../src/nora-story-profile-adapter.js', import.meta.url), 'utf8');
        const start = source.indexOf('export function runStoryProfileAdapter(');
        const child = Object.assign(new EventEmitter(), {
            stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
            killed: [], kill(signal) { this.killed.push(signal); return true; },
        });
        const timers = [];
        const delays = [];
        const run = new Function('spawn', 'adapterPath', 'setTimeout', 'clearTimeout', `${source.slice(start).replace('export function', 'function')}; return runStoryProfileAdapter;`)(
            () => child, 'fixture.py', (callback, delay) => { timers.push(callback); delays.push(delay); return timers.length; }, () => {},
        );
        return { child, timers, delays, run };
    }

    test('paid reflection preview uses the model deadline, not the short read deadline', async () => {
        const { child, delays, run } = fixture();
        const pending = run('reflect-preview', {});
        assert.equal(delays[0], 360000);
        child.stdout.write('{}'); child.emit('close', 0);
        await pending;
    });

    test('Story Profile child process has a wall-clock deadline and termination escalation', async () => {
        const { child, timers, run } = fixture();
        const pending = run('reflect', {});
        assert.ok(timers.length, 'a socket timeout in Python is not a total process deadline');
        const rejected = assert.rejects(pending, /deadline/);
        timers[0]();
        await rejected;
        assert.deepEqual(child.killed, ['SIGTERM']);
        timers[1]();
        assert.deepEqual(child.killed, ['SIGTERM', 'SIGKILL']);
        child.emit('close', null, 'SIGKILL');
    });

    test('Story Profile child signal exit is not reported as successful code zero', async () => {
        const { child, run } = fixture();
        const pending = run('reflect', {});
        const rejected = assert.rejects(pending, /terminated/);
        child.emit('close', null, 'SIGTERM');
        await rejected;
    });

    test('Story Profile output is bounded without echoing raw child output', async () => {
        const { child, run } = fixture();
        const pending = run('reflect', {});
        const rejected = assert.rejects(pending, /output limit/);
        child.stderr.write('x'.repeat(256 * 1024 + 1));
        await rejected;
        child.emit('close', 1);
    });
});

// nora-profile-resources.test.mjs
await describe("profile resources", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: crypto } = await import("node:crypto");
    const { default: fs } = await import("node:fs");
    const { default: vm } = await import("node:vm");
    const { createRequire } = await import("node:module");
    const { default: test } = await import("node:test");

    const require = createRequire(import.meta.url);
    const { parse } = require('@adobe/css-tools');
    const read = name => fs.readFileSync(new URL(`../public/${name}`, import.meta.url), 'utf8');
    const baseline = JSON.parse(fs.readFileSync(new URL('./fixtures/nora-profile-ui-baseline.json', import.meta.url), 'utf8'));
    const html = read('actor.html');
    const actor = read('actor.js');
    const i18n = read('i18n.js');
    const style = read('console.css');
    const sha = text => crypto.createHash('sha256').update(text).digest('hex');

    function normalizeRules(rules) {
        return rules.filter(r => r.type !== 'comment').map(r => r.type === 'rule'
            ? { selectors: r.selectors, declarations: r.declarations.filter(d => d.type === 'declaration').map(d => [d.property, d.value]) }
            : { media: r.media, rules: normalizeRules(r.rules) });
    }

    function locale({ query = '', session = '', browser = 'en', blocked = false, document = {} } = {}) {
        const stored = new Map(session ? [['cc_lang', session]] : []);
        const scope = {
            URLSearchParams, location: { search: query }, navigator: { language: browser }, document,
            sessionStorage: {
                getItem: key => { if (blocked) throw new Error('storage blocked'); return stored.get(key); },
                setItem: (key, value) => { if (blocked) throw new Error('storage blocked'); stored.set(key, value); },
            },
        };
        vm.runInNewContext(i18n + ';globalThis.result = I18N;', scope);
        return scope.result;
    }

    test('profile keeps the original CSS declarations, cascade, dark theme and mobile rules', () => {
        const rules = normalizeRules(parse(style).stylesheet.rules.filter(rule => !rule.selectors?.some(selector => /\.ac(?:Recap|StoryRecap|OtherStories|StoryDetails)/.test(selector))));
        assert.equal(sha(JSON.stringify(rules)), baseline.cssDigest);
        assert.doesNotMatch(style, /\.acReflection/);
        assert.ok(rules.some(r => r.media === '(prefers-color-scheme: dark)'));
        assert.ok(rules.some(r => r.media === '(max-width:760px)'));
        assert.match(style, /\.hidden\s*\{\s*display: none!important/);
        assert.doesNotMatch(style, /\.composer\b|\.prodList\b|\.modelSheet\b|--world-/);
        assert.ok(Buffer.byteLength(style) < 10000);
    });

    test('every static and dynamic profile label remains in the translation contract', () => {
        const keys = [...new Set([
            ...[...actor.matchAll(/\bt\('([^']+)'/g)].map(m => m[1]),
            ...[...html.matchAll(/data-(?:i18n(?:-aria|-placeholder|-title)?|doc-title)="([^"]+)"/g)].map(m => m[1]),
        ])].sort();
        // The yearbook now renders story progress. Legacy learning labels remain
        // translated for API/UI compatibility but are no longer yearbook controls.
        const retiredYearbookLabels = new Set(['acEntriesCount', 'acTimelineEmpty']);
        assert.deepEqual(keys.filter(key => !/^story(?:Progress|Recap)/.test(key)), baseline.uiKeys.filter(key => !retiredYearbookLabels.has(key)));
        for (const language of ['zh', 'zh-Hant', 'en']) {
            const labels = locale({ query: '?lang=' + language });
            for (const key of keys.filter(key => /^story(?:Progress|Recap)/.test(key))) assert.notEqual(labels.t(key), key, `${language}: ${key}`);
        }
        assert.doesNotMatch(html + actor, /reflectionPanel|reflectionWorld|reflectionRun/);
        assert.doesNotMatch(i18n, /newWorld:|modelSheetTitle:|worldbookLibrary:|function renderName/);
        assert.ok(Buffer.byteLength(i18n) < 20000);
    });

    test('profile resources have stable content-versioned URLs after deployment', () => {
        for (const asset of ['console.css', 'i18n.js']) {
            assert.ok(html.includes(`"${asset}?v=${sha(read(asset)).slice(0, 16)}"`), asset);
            assert.ok(!html.includes(`"${asset}"`), 'unversioned reference: ' + asset);
        }
    });

    for (const [language, digests] of Object.entries(baseline.translationDigests)) {
        test(`profile preserves all ${language} labels and identity overrides`, () => {
            const identities = [null, {}, { persona_name: '若棠', persona_name_en: 'Ruotang', actor_name: '档案', actor_name_en: 'Archive' }];
            identities.forEach((identity, index) => {
                const labels = locale({ query: '?lang=' + language });
                if (identity) labels.setIdentity(identity);
                const values = baseline.uiKeys.map(key => [key, labels.t(key, { n: 12, m: 3, next: 'NEXT', err: 'ERR' })]);
                assert.ok(values.every(([key, value]) => key !== value));
                assert.equal(sha(JSON.stringify(values)), digests[index]);
            });
        });
    }

    test('ClawChat URL locale wins; session and browser fallbacks still work', () => {
        for (const [options, expected] of [
            [{ query: '?lang=en-US', session: 'zh', browser: 'zh-TW' }, 'en'],
            [{ session: 'zh-TW', browser: 'en' }, 'zh-Hant'],
            [{ browser: 'zh-CN' }, 'zh'],
            [{ browser: 'ja' }, 'en'],
            [{ query: '?lang=zh-TW', blocked: true, browser: 'en' }, 'zh-Hant'],
            [{ blocked: true, browser: 'zh' }, 'zh'],
        ]) assert.equal(locale(options).lang, expected);
    });

    test('static title, back-button accessibility and labels still follow the locale', () => {
        const text = { dataset: { i18n: 'personalitySave' } };
        const aria = { dataset: { i18nAria: 'ariaBack' }, setAttribute(key, value) { this[key] = value; } };
        const document = {
            documentElement: {}, body: { dataset: { docTitle: 'appWindowTitleActor' } },
            querySelectorAll: selector => ({ '[data-i18n]': [text], '[data-i18n-aria]': [aria] })[selector] || [],
        };
        const labels = locale({ query: '?lang=en', document });
        labels.setIdentity({ actor_name_en: 'My Archive' });
        labels.applyStatic();
        assert.equal(document.title, 'My Archive');
        assert.equal(document.documentElement.lang, 'en');
        assert.equal(text.textContent, labels.t('personalitySave'));
        assert.equal(aria['aria-label'], labels.t('ariaBack'));
    });
});
