// Static architecture contracts share immutable source reads within this process.
import fs from 'node:fs';
const contractText = new Map();
function readContractFile(file, options) {
    if (options !== 'utf8') return fs.readFileSync(file, options);
    const key = file instanceof URL ? file.href : String(file);
    if (!contractText.has(key)) contractText.set(key, fs.readFileSync(file, options));
    return contractText.get(key);
}

// nora-world-core-contract.mjs
{
    const { default: fs } = await import("node:fs");
    const { default: path } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const { init, parse } = await import("es-module-lexer");
    const { Linter } = await import("eslint");

    const testsRoot = path.dirname(fileURLToPath(import.meta.url));
    const moduleRoot = path.resolve(testsRoot, '../src/nora-world-core');
    const files = fs.readdirSync(moduleRoot).filter(file => file.endsWith('.js')).sort();
    if (!files.length) throw new Error('Nora World Core source files are missing.');

    const forbidden = [
        /from ['"][^'"]*public\//,
        /from ['"][^'"]*nora-adapters\//,
    ];
    const browserGlobals = ['window', 'document', 'globalThis', 'jQuery'];
    const linter = new Linter();
    function restrictedGlobals(source, names) {
        return linter.verify(source, { parserOptions: { ecmaVersion: 'latest', sourceType: 'module' },
            rules: { 'no-restricted-globals': ['error', ...names] } });
    }
    // A data field or a function argument named document is not browser access.
    if (restrictedGlobals('function read(document) { return document.value; } const value = { document: 1 };', browserGlobals).length
        || !restrictedGlobals('document.querySelector("p");', browserGlobals).length
        || !restrictedGlobals('consume(window);', browserGlobals).length) throw new Error('Browser boundary analysis is not distinguishing data from globals.');

    // These modules are shared data/validation, not browser adapters. Keep one
    // implementation, but verify they cannot acquire browser/ST or I/O dependencies.
    const sharedRoot = path.resolve(moduleRoot, '../../public/scripts');
    const sharedModules = [
        'nora-worlds/world-theme.js',
        'nora-worlds/worldbook-bindings.js',
        'nora-worlds/story-context.js',
        'nora-worlds/character-references.js',
        'nora-worlds/world-preset.js',
        'nora-worlds/reading-preferences.js',
        'nora-worlds/preset-file.js',
        'nora-compat/mvu-compatibility.js',
        'nora-compat/mvu-protocol.js',
        'nora-compat/prompt-template-compatibility.js',
    ];
    const sharedPaths = new Set(sharedModules.map(relative => path.resolve(sharedRoot, relative)));
    await init;
    for (const relative of sharedModules) {
        const file = path.resolve(sharedRoot, relative);
        const schema = readContractFile(file, 'utf8');
        // Pure modules may share definitions, but every dependency must itself be
        // in this checked set. Dynamic and platform imports remain forbidden.
        for (const dependency of parse(schema)[0]) {
            if (dependency.d !== -1 || !dependency.n?.startsWith('.')
                || !sharedPaths.has(path.resolve(path.dirname(file), dependency.n))) {
                throw new Error(`Shared compatibility module ${relative} has an unchecked dependency: ${dependency.n}`);
            }
        }
        const issues = restrictedGlobals(schema, [...browserGlobals, 'fetch', 'process', 'SillyTavern', 'localStorage']);
        if (issues.length) throw new Error(`Shared compatibility module ${relative} must remain platform-independent: ${issues[0].message}`);
        for (const pattern of forbidden) {
            if (pattern.test(schema)) throw new Error(`Shared compatibility module ${relative} must remain platform-independent: ${pattern}`);
        }
    }

    for (const file of files) {
        let source = readContractFile(path.join(moduleRoot, file), 'utf8');
        const issues = restrictedGlobals(source, browserGlobals);
        if (issues.length) throw new Error(`${file} crosses the browser/ST compatibility seam: ${issues[0].message}`);
        for (const dependency of parse(source)[0].reverse()) {
            if (dependency.d === -1 && dependency.n?.startsWith('.')
                && sharedPaths.has(path.resolve(moduleRoot, dependency.n))) {
                source = source.slice(0, dependency.ss) + source.slice(dependency.se);
            }
        }
        for (const pattern of forbidden) {
            if (pattern.test(source)) throw new Error(`${file} crosses the browser/ST compatibility seam: ${pattern}`);
        }
    }

    console.log(`nora-world-core-contract=PASS files=${files.length}`);
}

// nora-world-capability-contract.mjs
{
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: path } = await import("node:path");

    const root = path.resolve(import.meta.dirname, '../../..');
    const read = relative => readContractFile(path.join(root, relative), 'utf8');

    const domain = read('engine/sillytavern/src/nora-world-core/domain.js');
    const core = read('engine/sillytavern/src/nora-world-core/service.js');
    const endpoint = read('engine/sillytavern/src/endpoints/nora-worlds-v2.js');
    const client = read('engine/sillytavern/public/scripts/nora-worlds/world-core-client.js');
    const controller = read('engine/sillytavern/public/scripts/nora-worlds/world-capability-controller.js');
    const renderReadiness = read('engine/sillytavern/public/scripts/nora-worlds/world-render-readiness.js');
    const script = read('engine/sillytavern/public/script.js');
    const adapter = read('engine/sillytavern/public/scripts/nora-adapters/st-card-adapter.js');
    const ui = read('native-extensions/nora-ui/index.js');
    const worldController = read('native-extensions/nora-ui/world-controller.js');
    const startupController = read('native-extensions/nora-ui/startup-controller.js');
    const panelController = read('native-extensions/nora-ui/panel-controller.js');

    for (const signal of [
        'beginWorldCapabilityAttempt',
        'settleWorldCapabilityAttempt',
        'attempt_id',
        'duration_ms',
        'evidence',
        'NORA_CAPABILITY_ATTEMPT_CONFLICT',
    ]) {
        assert.match(domain, new RegExp(signal), `World manifest capability state is missing: ${signal}`);
    }
    assert.match(core, /beginCapabilityAttempt[\s\S]*settleCapabilityAttempt/);
    assert.match(endpoint, /capabilities\/:capability\/attempts[\s\S]*attempts\/:attemptId/);
    assert.match(client, /beginCapabilityAttempt[\s\S]*settleCapabilityAttempt/);

    assert.match(controller, /CAPABILITY_ORDER\s*=\s*Object\.freeze\(\['prompt_template', 'regex', 'tavern_helper', 'mvu'\]\)/);
    assert.match(controller, /runtime\.ensureCharacterCapability\(character, capability, \{ worldId \}\)/);
    assert.match(controller, /status:\s*'DEGRADED'[\s\S]*client\.settleCapabilityAttempt/);
    assert.match(controller, /const runtimeVerified = new Set\(\)/, 'page runtime readiness must not reuse persisted READY evidence');
    assert.match(controller, /return Object\.freeze\(\{\s*prepare,\s*ensure,\s*retry:/, 'the controller must expose one pre-render preparation owner, one persistence owner and an explicit retry path');

    for (const signal of [
        "normalized === 'prompt_template'",
        "normalized === 'regex'",
        "normalized === 'tavern_helper'",
        'NORA_MVU_TIMEOUT',
        "api: 'getMvuData'",
        'extension_active: true',
        'character_allowed: true',
    ]) {
        assert.match(adapter, new RegExp(signal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `ST readiness adapter is missing: ${signal}`);
    }

    const baseActivation = worldController.indexOf('worldRuntime.activate(current.id');
    const supportingSchedule = worldController.indexOf('scheduleSupportingContent(current, current.interactionId)');
    assert.ok(baseActivation >= 0 && supportingSchedule > baseActivation, 'supporting capability settlement must remain after base World activation');
    assert.match(renderReadiness, /export function registerWorldRenderReadiness[\s\S]*export async function prepareWorldRender/);
    assert.match(ui, /registerWorldRenderReadiness\(\(\{ worldId \}\) => prepareWorldCapabilities\(worldId\)\)/, 'Nora UI must register the sole display-capability preparation owner');
    const displayPreparation = script.indexOf("snapshotStep('display-capabilities', () => prepareWorldRender(");
    const chatPreRender = script.indexOf("snapshotStep('event.chat-pre-render'");
    const domRender = script.indexOf("snapshotStep('dom-render', printMessages)");
    assert.ok(displayPreparation >= 0 && chatPreRender > displayPreparation && domRender > chatPreRender, 'display capabilities must settle at the ST render boundary before extension hooks and DOM rendering');
    assert.doesNotMatch(worldController, /prepareWorldCapabilities/, 'World selection must not duplicate display-capability preparation');
    assert.doesNotMatch(startupController, /loadWorldCapabilities|promptCharacterCapabilities/, 'startup must not duplicate World capability ownership');
    assert.match(panelController, /data-retry-capability[\s\S]*retryWorldCapability/);

    const browserSources = [worldController, startupController, panelController].join('\n');
    assert.doesNotMatch(browserSources, /ensureCharacterCapability\(/, 'Nora UI controllers must not execute ST readiness adapters directly');

    console.log('nora-world-capability-contract=PASS');
}

// nora-story-core-contract.mjs
{
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: path } = await import("node:path");

    const root = path.resolve(import.meta.dirname, '..');
    const read = relative => readContractFile(path.join(root, relative), 'utf8');
    const core = read('public/scripts/nora-story-core/index.js');
    const runtime = read('public/scripts/nora-runtime/index.js');

    for (const domain of ['state', 'messages', 'cards', 'worldbook', 'model', 'mvu', 'settings', 'transport']) {
        assert.match(core, new RegExp(`\\b${domain}:`), `story core must expose the ${domain} domain`);
    }
    assert.match(core, /createNoraStoryCore/);
    assert.doesNotMatch(core, /document\.|querySelector|NoraUI/, 'the story core must not depend on the product UI');
    assert.match(runtime, /createNoraStoryCore\(\)/);
    assert.doesNotMatch(runtime, /createStRuntimeAdapter|createStWorldAdapter|createWorldRegistryClient|createWorldRuntime/);
    assert.match(runtime, /whenAppReady:\s*story\.state\.whenReady/);
    assert.match(runtime, /ui\.mount\(\{ story \}\)/);
    assert.doesNotMatch(runtime, /story\.runtime|\bactions:/, 'runtime entry must not recreate the flat Runtime bridge');
    assert.doesNotMatch(core, /\bruntime,\s*\n\s*whenReady:|\bwhenReady:\s*domains\.state\.whenReady/, 'story surface must expose readiness through the state domain only');

    console.log('nora-story-core-contract=PASS');
}

// nora-chat-window-contract.mjs
{
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");

    const source = readContractFile(new URL('../public/script.js', import.meta.url), 'utf8');
    const regexExtension = readContractFile(new URL('../public/scripts/extensions/regex/index.js', import.meta.url), 'utf8');
    const endpoint = readContractFile(new URL('../src/endpoints/chats.js', import.meta.url), 'utf8');
    const earlyShell = readContractFile(new URL('../public/index.html', import.meta.url), 'utf8');
    const messageAdapter = readContractFile(new URL('../public/scripts/nora-adapters/st-message-adapter.js', import.meta.url), 'utf8');
    const tokenizers = readContractFile(new URL('../public/scripts/tokenizers.js', import.meta.url), 'utf8');
    const tokenizerEndpoint = readContractFile(new URL('../src/endpoints/tokenizers.js', import.meta.url), 'utf8');
    const noraStyle = readContractFile(new URL('../../../native-extensions/nora-ui/style.css', import.meta.url), 'utf8');

    assert.match(source, /const NORA_CHAT_WINDOW_SIZE = 40;/, 'Nora should request a bounded initial message window');
    assert.match(source, /function getChatRenderWindowSize\(\)[\s\S]*?power_user\.chat_truncation[\s\S]*?NORA_CHAT_WINDOW_SIZE/, 'Nora windowing must preserve the upstream fallback');
    assert.match(source, /function getChatRenderWindowSize\(\)[\s\S]*?noraChatWindowState\.showFullHistory[\s\S]*?chat\.length\s*:\s*NORA_CHAT_WINDOW_SIZE/, 'data hydration alone must not expand the visible Nora chat window');
    assert.match(source, /export async function showMoreMessages\([^)]*\)[\s\S]*?ensureNoraFullChatLoaded\(\{ revealHistory: true \}\)[\s\S]*?return;/, 'the explicit Nora history action must reveal the complete history');
    assert.match(source, /export async function ensureNoraFullChatLoaded\(\{ revealHistory = false \} = \{\}\)/, 'Nora must expose a data-only full-history safety gate with explicit presentation opt-in');
    assert.match(source, /ensureNoraFullChatLoaded\(\{ revealHistory = false \} = \{\}\)[\s\S]*?state\.start = 0;[\s\S]*?state\.fullHistoryLoaded = true;/, 'full hydration must retain explicit complete-data state');
    assert.match(source, /if \(revealHistory[\s\S]*?revealNoraFullHistory/, 'only an explicit reveal request may expand the rendered history');
    assert.doesNotMatch(source, /state\.total = chat\.length;\s*await printMessages/, 'background history hydration must not rerender the chat');
    assert.match(source, /body\.nora_window\s*=\s*NORA_CHAT_WINDOW_SIZE/, 'Nora chat requests must ask the server for a bounded window');
    assert.match(source, /isNoraProductMode\(\)[\s\S]*?ensureNoraFullChatLoaded\(\)[\s\S]*?GENERATION_STARTED/, 'generation must hydrate complete history before prompt assembly');
    assert.match(source, /export async function saveChat\([^)]*\)[\s\S]*?isCurrentNoraChatSave[\s\S]*?ensureNoraFullChatLoaded\(\)[\s\S]*?const trimmedChat/, 'the lowest client persistence boundary must hydrate the active Nora chat before snapshotting it');
    assert.match(source, /previousScrollTop \+ scrollElement\.scrollHeight - previousScrollHeight/, 'revealing complete history must retain the visible reading position');
    assert.match(source, /function noraHistoryControlHost\(\)[\s\S]*?document\.getElementById\('nora-chat'\)/, 'Nora must own its history control outside the mutable ST message list');
    assert.match(source, /export async function printMessages\(\{ announceRendered = false, scrollToBottom = true \} = \{\}\)[\s\S]*?\$\('#show_more_messages'\)\.remove\(\)[\s\S]*?chatElement\.before\(control\)/, 'initial rendering must expose one persistent full-history action before the ST message list');
    assert.match(source, /control\.textContent = '查看全部历史消息'/, 'Nora history control must use one stable, concise label');
    assert.doesNotMatch(source, /查看全部历史消息（还有 \$\{remaining\} 条）/, 'Nora history control must not expose internal window counts');
    assert.match(noraStyle, /#nora-chat #show_more_messages\s*\{[\s\S]*?display:\s*block;[\s\S]*?margin:\s*0 auto 18px;/, 'Nora history control must be centered in the reading surface');
    assert.match(source, /loadFullNoraHistoryFromUi\(\)[\s\S]*?ensureNoraFullChatLoaded\(\{ revealHistory: true \}\)[\s\S]*?全部历史消息加载失败，请重试/, 'the explicit history action must hydrate and reveal everything while remaining retryable');
    assert.doesNotMatch(source, /nora_before|noraFullHistoryLoadPromise/, 'removed incremental paging and duplicate UI promise state must not remain');
    assert.match(source, /export async function refreshCurrentChatDisplay\(/, 'extensions must have a presentation-only refresh path');
    assert.match(regexExtension, /eventSource\.on\(event_types\.CHAT_PRE_RENDER[\s\S]*checkCharEmbeddedRegexScripts\(\{ preRender: true \}\)/, 'Nora regex activation must prepare scoped display rules before the first message render');
    assert.match(regexExtension, /checkCharEmbeddedRegexScriptsAfterChatChange\(\)[\s\S]*if \(isNoraProductMode\(\)\) return;/, 'Nora must not repeat regex activation after its first render');
    assert.doesNotMatch(source, /observeNoraEarlierHistory|noraEarlierHistoryObserver/, 'full-history loading must not depend on viewport observer timing');
    assert.match(source, /chat\.slice\(firstId, messageId\)/, 'windowing should slice only the rendered view');
    assert.match(endpoint, /export function getChatWindowData\(/, 'the server must own chat response windowing');
    assert.match(endpoint, /request\.body\.nora_window[\s\S]*?getChatWindowData/, 'the existing chat route must opt into windowed responses only for Nora');
    assert.match(endpoint, /isNoraPartialChatOverwrite[\s\S]*?NORA_PARTIAL_CHAT_SAVE/, 'the server must reject a bounded Nora tail before it overwrites complete history');
    assert.doesNotMatch(earlyShell, /\/api\/chats\/get|nora_window|__NORA_CHAT_PROMISES__/, 'the v2 shell must not prefetch a legacy chat before the authoritative World is selected');
    assert.match(messageAdapter, /async function sendText\([^)]*\)\s*\{\s*(?:assertActive\(signal\);\s*)?const \{ current: before \} = await hydrateHistory\(\)/, 'Nora sendText must preserve complete history before generation');
    assert.match(messageAdapter, /async function editAndRegenerate\([^)]*\)\s*\{\s*(?:assertActive\(signal\);\s*)?let \{ current, messageId \} = await hydrateHistory\(id\)/, 'Nora editAndRegenerate must hydrate and translate the visible message id');
    assert.match(messageAdapter, /runBackupTransaction\(execute\)/, 'edit-and-regenerate must collapse intermediate ST saves into one recovery snapshot');
    assert.match(messageAdapter, /execute\(\{ saveBeforeGeneration: true \}\)/, 'older runtimes must still persist the edited user turn before generation');
    assert.match(messageAdapter, /async function swipe\([^)]*\)\s*\{\s*const \{ current, messageId \} = await hydrateHistory\(id\)/, 'Nora swipe must hydrate and translate the visible message id');
    assert.match(messageAdapter, /regenerate:\s*async \(\{ signal \} = \{\}\) => \{\s*assertActive\(signal\);\s*await hydrateHistory\(\)/, 'Nora regenerate must honor cancellation and preserve complete history');
    assert.match(messageAdapter, /editMessage:\s*async \(id, text\) => \{\s*const \{ current, messageId \} = await hydrateHistory\(id\)/, 'Nora editMessage must hydrate and translate the visible message id');
    assert.match(source, /if \(!isNoraProduct\)\s*\{\s*await criticalExtensionActivation;/, 'ordinary ST may still block on critical extensions');
    assert.doesNotMatch(source, /messageElement\.find\('\.avatar img'\)\.attr\('src', avatarImg\);/, 'hidden Nora message avatars must not start thumbnail requests');
    assert.match(source, /export async function runNoraChatBackupTransaction\(operation\)/, 'the ST compatibility boundary must expose one chat-backup transaction');
    // Transaction suppression, failure and World isolation are exercised through
    // the actual save functions in nora-mvu-save-confirmation.test.mjs.
    assert.match(tokenizers, /export async function prefetchTokenCountsOpenAI\(messages\)/, 'OpenAI prompt preparation must expose batched token-cache warming');
    assert.match(tokenizers, /\/api\/tokenizers\/openai\/count-batch/, 'batched token warming must use one Nora/ST server request');
    assert.match(tokenizerEndpoint, /router\.post\('\/openai\/count-batch'/, 'the server must expose the batched OpenAI tokenizer route');
    assert.match(tokenizerEndpoint, /Promise\.all\(messages\.map/, 'batch token counting may parallelize local tokenizer work but must not serialize client round trips');

    console.log('nora-chat-window-contract=PASS');
}

// nora-compatibility-seam-contract.mjs
{
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: path } = await import("node:path");
    const { fileURLToPath } = await import("node:url");

    const engineRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const uiPath = path.resolve(engineRoot, '..', '..', 'native-extensions', 'nora-ui', 'index.js');
    const ui = readContractFile(uiPath, 'utf8');
    const runtime = readContractFile(path.join(engineRoot, 'public', 'scripts', 'nora-runtime', 'index.js'), 'utf8');
    const worldRuntime = readContractFile(path.join(engineRoot, 'public', 'scripts', 'nora-worlds', 'world-core-runtime.js'), 'utf8');
    const worldClient = readContractFile(path.join(engineRoot, 'public', 'scripts', 'nora-worlds', 'world-core-client.js'), 'utf8');
    const adaptersRoot = path.join(engineRoot, 'public', 'scripts', 'nora-adapters');

    for (const [file, factory] of [
        ['st-message-adapter.js', 'createStMessageAdapter'],
        ['st-card-adapter.js', 'createStCardAdapter'],
        ['st-worldbook-adapter.js', 'createStWorldbookAdapter'],
        ['st-model-adapter.js', 'createStModelAdapter'],
        ['st-mvu-settings-adapter.js', 'createStMvuSettingsAdapter'],
        ['st-settings-adapter.js', 'createStSettingsAdapter'],
    ]) {
        const modulePath = path.join(adaptersRoot, file);
        assert.equal(fs.existsSync(modulePath), true, `${file} must own its ST compatibility responsibility`);
        const source = readContractFile(modulePath, 'utf8');
        assert.match(source, new RegExp(`export function ${factory}\\b`), `${file} must expose ${factory}`);
        assert.match(
            readContractFile(path.join(adaptersRoot, 'st-runtime-adapter.js'), 'utf8'),
            new RegExp(`import \\{ ${factory} \\} from './${file.replace('.', '\\.')}';`),
            `the runtime adapter must compose ${factory}`,
        );
    }

    assert.doesNotMatch(ui, /\bgetContext\b|\bcurrentContext\b|\bcontextProvider\b/, 'Nora UI must not receive the raw ST context');
    assert.doesNotMatch(ui, /\.eventSource\b|\.eventTypes\b/, 'Nora UI lifecycle events must cross the runtime adapter');
    assert.doesNotMatch(
        ui,
        /\.(?:getRequestHeaders|loadWorldInfo|saveWorldInfo|updateWorldInfoList|convertCharacterBook|unshallowCharacter|updateMessageBlock|setExtensionPrompt|saveSettingsDebounced)\b/,
        'Nora UI must not call ST compatibility methods directly',
    );
    assert.match(ui, /function mount\(\{ story \}\)/, 'Nora UI must mount through the named story domain interfaces only');
    assert.doesNotMatch(ui, /story\.runtime|function mount\(\{\s*runtime/, 'Nora UI must not accept the flat Runtime bridge');

    assert.doesNotMatch(runtime, /getCompatibilityContext/, 'Nora Runtime must not expose a raw ST compatibility escape hatch');
    const mountArguments = [...runtime.matchAll(/ui\.mount\(([\s\S]*?)\);/g)].map(match => match[1].replace(/\s/g, ''));
    assert.deepEqual(mountArguments, ['{story}'], 'Only the named Story surface may be passed to UI; inspect the mount call, not subsequent control setup');
    assert.match(runtime, /whenAppReady:\s*story\.state\.whenReady/, 'the public ready lifecycle must resolve through the story state domain');

    assert.doesNotMatch(worldRuntime, /\bgetContext\b|\brequireContext\b|SillyTavern/, 'World runtime must depend on the World adapter interface');
    assert.match(worldRuntime, /export function createWorldCoreRuntime\(runtime,/, 'World runtime must receive the World adapter interface');
    assert.doesNotMatch(worldRuntime, /create:\s*\(\)\s*=>|references:\s*async/, 'World runtime must not advertise placeholder capabilities');
    assert.doesNotMatch(worldClient, /\bgetContext\b|\brequireContext\b|SillyTavern/, 'World client must receive request headers through the transport interface');

    console.log('nora-compatibility-seam-contract=PASS');
}
