// Static architecture contracts share immutable source reads within this process.
import fs from 'node:fs';
const contractText = new Map();
function readContractFile(file, options) {
    if (options !== 'utf8') return fs.readFileSync(file, options);
    const key = file instanceof URL ? file.href : String(file);
    if (!contractText.has(key)) contractText.set(key, fs.readFileSync(file, options));
    return contractText.get(key);
}

// nora-headless-config-contract.mjs
{
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: path } = await import("node:path");
    const { fileURLToPath } = await import("node:url");

    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const read = relativePath => readContractFile(path.join(root, relativePath), 'utf8');

    const html = read('public/index.html');
    const script = read('public/script.js');
    const authorsNote = read('public/scripts/authors-note.js');
    const cfg = read('public/scripts/cfg-scale.js');
    const logprobs = read('public/scripts/logprobs-state.js');

    for (const legacyId of [
        'movingDivs',
        'floatingPrompt',
        'cfgConfig',
        'logprobsViewer',
        'option_toggle_AN',
        'option_toggle_CFG',
        'option_toggle_logprobs',
        'extension_floating_prompt',
        'chat_cfg_guidance_scale',
        'global_cfg_guidance_scale',
    ]) {
        assert.doesNotMatch(html, new RegExp(`id=["']${legacyId}["']`), `${legacyId} must not exist in the Nora product DOM`);
    }

    assert.doesNotMatch(script, /\binitLogprobs\b/, 'startup must not initialize the removed token-probability UI');
    assert.match(script, /saveLogprobsForActiveMessage/, 'generation may retain headless logprob storage');
    assert.doesNotMatch(script, /scripts\/logprobs\.js/, 'generation must use the headless logprob state module');

    assert.match(authorsNote, /export function getAuthorsNoteState\(/);
    assert.match(authorsNote, /export function updateAuthorsNoteState\(/);
    assert.doesNotMatch(authorsNote, /\$\(|document\.|floatingPrompt|extension_floating_/, 'author notes must be state-only');

    assert.match(cfg, /export function getCfgState\(/);
    assert.match(cfg, /export function updateCfgState\(/);
    assert.doesNotMatch(cfg, /\$\(|document\.|cfgConfig|chat_cfg_|chara_cfg_|global_cfg_/, 'CFG must be state-only');

    assert.match(logprobs, /export function saveLogprobsForActiveMessage\(/);
    assert.doesNotMatch(logprobs, /\$\(|document\.|renderAlternativeTokensView|renderTopLogprobs|initLogprobs|callGenericPopup|Generate\(/, 'logprobs must be a headless data store');

    console.log('nora-headless-config-contract=PASS');
}

// nora-critical-startup-contract.mjs
{
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: path } = await import("node:path");
    const { fileURLToPath } = await import("node:url");

    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const script = readContractFile(path.join(root, 'public/script.js'), 'utf8');
    const systemMessages = readContractFile(path.join(root, 'public/scripts/system-messages.js'), 'utf8');
    const i18n = readContractFile(path.join(root, 'public/scripts/i18n.js'), 'utf8');
    const noraEntry = readContractFile(path.join(root, 'public/nora-entry.js'), 'utf8');
    const index = readContractFile(path.join(root, 'public/index.html'), 'utf8');
    const bootEndpoint = readContractFile(path.join(root, 'src/endpoints/nora-boot.js'), 'utf8');
    const bootstrap = readContractFile(path.join(root, 'src/nora-bootstrap.js'), 'utf8');
    const extensions = readContractFile(path.join(root, 'public/scripts/extensions.js'), 'utf8');
    const stKernel = readContractFile(path.join(root, 'public/scripts/nora-compat/st-kernel.js'), 'utf8');
    const worldController = readContractFile(path.resolve(root, '../../native-extensions/nora-ui/world-controller.js'), 'utf8');
    const singleQuote = String.fromCharCode(39);

    assert.match(
        script,
        /from ['"]\.\/scripts\/extensions\.js['"];/,
        'ST core must use the canonical extensions module URL shared by card runtimes',
    );
    assert.doesNotMatch(
        script,
        /from ['"]\.\/scripts\/extensions\.js\?v=/,
        'a versioned extensions import creates a second settings module for complex-card runtimes',
    );

    const firstLoadStart = script.indexOf('async function firstLoadInit()');
    const firstLoadEnd = script.indexOf('async function fixViewport()', firstLoadStart);

    assert.notEqual(firstLoadStart, -1, 'script.js must define firstLoadInit');
    assert.notEqual(firstLoadEnd, -1, 'script.js must retain a boundary after firstLoadInit');

    const firstLoad = script.slice(firstLoadStart, firstLoadEnd);
    const criticalReady = firstLoad.indexOf('await criticalExtensionActivation;');
    const criticalMountYield = firstLoad.indexOf('await new Promise(resolve => setTimeout(resolve, 0));');
    const appReady = firstLoad.indexOf('eventSource.emit(event_types.APP_READY)');
    const deferredStart = firstLoad.indexOf('finishDeferredInitialization(criticalExtensionActivation)');

    assert.match(firstLoad, /if \(!isNoraProduct\)\s*\{\s*await criticalExtensionActivation;\s*\}/, 'upstream ST must still wait for baseline extensions');
    assert.ok(criticalReady < criticalMountYield, 'the upstream-only extension gate must remain before the final mount yield');
    assert.ok(criticalMountYield < appReady, 'APP_READY must not race ahead of baseline extension mounting');
    assert.ok(appReady < deferredStart, 'non-critical extensions must remain deferred until after APP_READY');
    assert.match(firstLoad, /const metadataTasks = \[[^]*timedBootStep\('client-version'[^]*timedBootStep\('secrets-state'[^]*await Promise\.all\(metadataTasks\)/, 'bundled bootstrap metadata must apply concurrently');
    assert.match(firstLoad, /if \(!isNoraProduct\) metadataTasks\.push\(timedBootStep\('locales'/, 'only the upstream UI may block on localization');
    assert.match(firstLoad, /const settingsTasks = \[timedBootStep\('settings-core'[^]*if \(!isNoraProduct\) settingsTasks\.push\(timedBootStep\('system-messages'/, 'Nora must not block settings on system templates');
    assert.doesNotMatch(firstLoad, /__NORA_LOAD_DEFERRED_STYLES__/, 'noncritical styles must not start on the core ready path');
    assert.match(script, /criticalExtensionNames\s*=\s*\[['"]regex['"]\]/, 'ordinary startup must load only the baseline regex runtime');
    assert.doesNotMatch(firstLoad, /mvu-runtime|JS-Slash-Runner/, 'complex-card runtimes must not block ordinary startup');
    assert.match(
        extensions,
        /NORA_PRODUCT_DEFERRED_EXTENSIONS[\s\S]*third-party\/JS-Slash-Runner[\s\S]*third-party\/nora-mvu/,
        'complex-card runtimes must be explicitly deferred',
    );
    assert.match(
        extensions,
        /Object\.keys\(manifests\)\.filter\(name => !noraProduct \|\| !NORA_PRODUCT_DEFERRED_EXTENSIONS\.includes\(name\)\)/,
        'deferred startup activation must not accidentally activate complex-card runtimes',
    );

    assert.match(
        firstLoad,
        /if \(!isNoraProduct\)\s*\{[^}]*coreDataTasks\.push\(timedBootStep\('backgrounds', getBackgrounds\)\);/,
        'Nora startup must not wait for the removed background library UI',
    );
    assert.match(
        systemMessages,
        /Promise\.all\(\[\s*renderTemplateAsync\('help'\),[\s\S]*renderTemplateAsync\('assistantNote'\),?\s*\]\)/,
        'system message templates must load concurrently instead of adding serial network latency',
    );
    assert.match(firstLoad, /timedBootSyncStep\('bootstrap-dom'[\s\S]*initSystemMessageCore\(\)/, 'the headless system-message interface must be available synchronously');
    assert.match(systemMessages, /export function initSystemMessageCore\(\)/, 'Nora needs a template-free system-message implementation');
    assert.match(systemMessages, /system_messages\[type\] \?\?= structuredClone\(defaultMessage\)/, 'every compatibility message type needs a headless fallback');
    assert.match(systemMessages, /const systemMessage = system_messages\[type\] \?\? system_messages\.generic/, 'unknown compatibility messages must degrade to a valid generic message');
    assert.match(systemMessages, /export function getSafetyChat\(\)[\s\S]*initSystemMessageCore\(\)/, 'chat reset must use the headless system-message interface');
    assert.match(i18n, /export \{ getCurrentLocale, addLocaleData, t \} from '.\/nora-i18n\/core.js'/, 'ST and extensions must share Nora translation data without the legacy locale UI');
    assert.doesNotMatch(noraEntry, /from ['"]\.\/locales\/zh-cn\.json['"]/, 'the full ST locale must not be compiled into the critical Nora entry bundle');
    assert.match(noraEntry, /startNoraRuntime\(\)\.then\([\s\S]*loadCompatibilityLocale\(\)/, 'the full ST locale must load only after the Nora runtime is usable');
    assert.doesNotMatch(
        index,
        /<link\s+rel="preload"\s+as="style"[^>]+nora-ui\/style\.css/,
        'Nora UI CSS must not be transferred once as a preload and again as a stylesheet',
    );
    assert.doesNotMatch(index, /<link\s+rel="manifest"/, 'the PWA manifest must not compete with the interactive startup path');
    assert.match(index, /legacy\.src = `\$\{globalThis\.__NORA_LEGACY_ASSET_BASE__\}\/dist\/nora\/legacy\.js`/, 'legacy libraries must load once from their independently versioned immutable asset');
    assert.match(index, /__NORA_TRACK_BOOT_RESOURCE__/, 'the early shell must record critical resource lifecycle events before the ST runtime exists');
    assert.match(index, /new PerformanceObserver[\s\S]*type: 'resource', buffered: true/, 'the early shell must capture completed browser resource timings');
    assert.match(index, /const stageTimeoutMs = 120_000/, 'each visible startup stage must have a two-minute timeout');
    assert.match(index, /__NORA_REPORT_EARLY_BOOT_METRICS__\('boot-stage-timeout'/, 'a stage timeout must be reported exactly from the visible startup owner');
    assert.match(index, /await globalThis\.__NORA_LOAD_MODULE__\(entryUrl\)[\s\S]*entryResource\.complete/, 'the Nora module graph must record successful evaluation');
    assert.match(index, /await globalThis\.__NORA_LOAD_MODULE__\(entryUrl\)[\s\S]*catch \(error\)[\s\S]*entryResource\.fail/, 'the Nora module graph must expose dependency load failures');
    assert.match(stKernel, /__NORA_TRACK_BOOT_RESOURCE__\?\.\('st-kernel-module', '\/script\.js'\)/, 'the ST kernel module import must expose its own resource lifecycle');
    assert.match(index, /source: 'dist\/nora\/legacy\.js'/, 'startup metrics must identify the standalone legacy asset');
    assert.match(index, /id="third-party_nora-ui-css"/, 'the Nora UI stylesheet must share the extension loader identity and load once');
    assert.match(extensions, /if \(existingStyle\.length > 0\)\s*\{\s*return Promise\.resolve\(\);/, 'an existing extension stylesheet must resolve without injecting a duplicate or hanging');
    const headShellStart = index.indexOf(
        'const shellNetworkPromise = fetch(' + singleQuote + '/api/nora-boot/shell' + singleQuote,
    );
    const headBootstrapStart = index.indexOf(
        'const runtimeBootstrapNetworkPromise = fetch(' + singleQuote + '/api/nora-boot/bootstrap' + singleQuote,
    );
    const manifestNetworkYield = index.indexOf('await globalThis.__NORA_SHELL_BOOTSTRAP_PROMISE__.catch(() => undefined)');
    const runtimeAssetGate = index.indexOf('globalThis.__NORA_START_RUNTIME_ASSETS__ =');
    const moduleLoaderStart = index.indexOf('globalThis.__NORA_MODULE_LOADER_PROMISE__ =');
    const bodyBootstrapReuse = index.indexOf('const bootstrapPromise = globalThis.__NORA_SHELL_BOOTSTRAP_PROMISE__');
    const bodyShellReuse = index.indexOf('const shellPromise = globalThis.__NORA_SHELL_DATA_PROMISE__');
    assert.notEqual(headShellStart, -1, 'the compact World summary request must start from the head');
    assert.notEqual(headBootstrapStart, -1, 'the aggregate runtime bootstrap request must still start from the head');
    assert.notEqual(runtimeAssetGate, -1, 'large runtime assets must have one explicit start gate');
    assert.equal(manifestNetworkYield, -1, 'a cold runtime manifest must not create a second network wave behind bootstrap');
    assert.notEqual(moduleLoaderStart, -1, 'the module loader must be initialized before runtime hydration');
    assert.notEqual(bodyShellReuse, -1, 'the early shell must reuse the head World summary request');
    assert.notEqual(bodyBootstrapReuse, -1, 'the early shell must reuse the head bootstrap request');
    assert.ok(headShellStart < headBootstrapStart, 'the compact visible-shell request must be scheduled first');
    assert.ok(headBootstrapStart < runtimeAssetGate, 'runtime bootstrap must be scheduled before the gated runtime assets');
    assert.ok(moduleLoaderStart < bodyBootstrapReuse, 'the module loader must be ready before the body hydrates');
    assert.match(index, /globalThis\.__NORA_RELEASE_GUARD_PROMISE__\s*=\s*shellNetworkPromise\.then/, 'the compact shell response must enforce shell/backend release coherence');
    assert.match(index, /globalThis\.__NORA_SHELL_DATA_PROMISE__\s*=\s*globalThis\.__NORA_RELEASE_GUARD_PROMISE__/, 'visible shell data must wait for the release guard');
    assert.match(index, /globalThis\.__NORA_SHELL_BOOTSTRAP_PROMISE__\s*=\s*Promise\.all/, 'runtime bootstrap must retain the release guard without blocking the visible shell');
    assert.match(index, /globalThis\.__NORA_CSRF_PROMISE__\s*=\s*runtimeBootstrapNetworkPromise\.then/, 'all startup telemetry must use the authoritative runtime bootstrap token');
    assert.match(index, /csrfToken\s*=\s*await Promise\.race\(\[\s*globalThis\.__NORA_CSRF_PROMISE__/, 'early telemetry must wait for the canonical CSRF token');
    assert.doesNotMatch(index, /__NORA_SHELL_DATA_PROMISE__\s*\|\|\s*globalThis\.__NORA_RUNTIME_BOOTSTRAP_NETWORK_PROMISE__/, 'the token-free World shell must never be used as a CSRF source');
    assert.match(index, /target\.searchParams\.set\('release', currentRelease\)[\s\S]*location\.replace\(target\.href\)/, 'a stale shell must navigate once to the current release URL');
    assert.doesNotMatch(
        index.slice(moduleLoaderStart, bodyBootstrapReuse),
        /__NORA_RELEASE_GUARD_PROMISE__|bootstrapNetworkPromise|Promise\.all/,
        'release validation must not serialize immutable manifest parsing behind bootstrap',
    );
    assert.match(
        index.slice(headShellStart, headBootstrapStart),
        /credentials:\s*'same-origin'[\s\S]*priority:\s*'high'/,
        'the compact visible-shell request must be authenticated and high priority',
    );
    assert.match(index.slice(headBootstrapStart, moduleLoaderStart), /priority:\s*'low'/, 'the larger runtime bootstrap must not outrank visible World summaries');
    assert.doesNotMatch(index, /fetch\(globalThis\.__NORA_INLINE_MANIFEST_URL__/, 'module routing must not require a second large request');
    assert.doesNotMatch(
        index.slice(bodyBootstrapReuse),
        /fetch\('\/api\/nora-boot\/bootstrap'/,
        'the body must not issue a duplicate aggregate bootstrap request',
    );
    assert.match(index, /shellPromise\.then\(\(shell\) => \{[\s\S]*render\(shell\)[\s\S]*reveal\(\)/, 'authoritative World summaries must reveal the existing shell before runtime hydration');
    assert.match(index, /function reveal\(\)[\s\S]*requestRuntime\('shell-visible'\)/, 'the visible World list must immediately start preparing the shared Tavern runtime');
    assert.match(index, /const queueAction = \(name,[\s\S]*requestRuntime\(name\)/, 'a World or product action must release the full runtime on explicit user intent');
    assert.match(index, /Promise\.all\(\[shellPromise, dataPromise\]\)[\s\S]*world\.id === lastWorldId && world\.lifecycleStatus === 'READY'[\s\S]*queueWorld\(resumeWorld, target, 'resume'\)/, 'returning users must resume only the persisted last World after validating it against the authoritative shell list');
    assert.match(index, /requestRuntime\('send'\)/, 'an early send must release the full runtime');
    assert.doesNotMatch(worldController, /async function openInitial\(/, 'the World controller must not infer a first World or own a second startup path');
    assert.doesNotMatch(index, /dataset\.noraInteractiveMs\s*\|\|=/, 'metadata arrival must not masquerade as an interactive application');
    assert.doesNotMatch(index, /__NORA_CHAT_PROMISES__|data\.initialWorld|data\.startup|worldCoreV2/, 'the early shell must not reconstruct a legacy World from bootstrap projections');
    assert.doesNotMatch(firstLoad, /nora-deferred-core|__NORA_DEFERRED_CORE_PROMISE__/, 'Nora must not retain a legacy UI hydration phase');
    assert.doesNotMatch(firstLoad, /noraRuntimeReadyPromise\.then\(\(\) => timedBootStep\('(?:locales|system-messages|user-avatars|personas)'/, 'Nora must not initialize removed ST UI after becoming usable');
    assert.match(firstLoad, /waitForNoraRuntimeReady\(\)[\s\S]*?activateCritical/, 'extension activation must start after the Nora UI is initialized, including empty workspaces');
    assert.doesNotMatch(index, /characters\.slice\(0, 3\)/, 'startup must not download arbitrary full character cards');
    assert.doesNotMatch(index, /recentAvatars/, 'startup must not prefetch every recent World card');
    assert.doesNotMatch(script, /globalThis\.__NORA_(?:CHAT|CHARACTER)_PROMISES__/, 'ST loading must not retain dead legacy bootstrap prefetch branches');
    assert.doesNotMatch(index, /__NORA_CHARACTERS_PROMISE__/, 'the shell must not expose a hidden full-card bootstrap dependency');
    assert.doesNotMatch(bootstrap, /listCharactersFn|characters:/, 'the runtime bootstrap must not scan or serialize the card library');
    assert.match(firstLoad, /if \(!isNoraProduct\)\s*\{\s*coreDataTasks\.push\(timedBootStep\('characters', getCharacters\)\)/, 'only upstream ST may block APP_READY on a full card-library scan');
    for (const retiredStartupRequest of [
        'fetch(' + singleQuote + '/csrf-token' + singleQuote + ')',
        'fetch(' + singleQuote + '/api/characters/all' + singleQuote,
        'fetch(' + singleQuote + '/api/chats/recent' + singleQuote,
    ]) {
        assert.doesNotMatch(index, new RegExp(retiredStartupRequest.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `early startup must not issue ${retiredStartupRequest}`);
    }
    assert.match(bootEndpoint, /router\.get\('\/shell'/, 'backend must expose one compact visible-shell route');
    assert.match(bootEndpoint, /router\.get\('\/bootstrap'/, 'backend must retain the aggregate runtime bootstrap route');

    console.log('nora-critical-startup-contract=PASS');
}

// nora-production-bundle-contract.mjs
{
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");

    const config = readContractFile(new URL('../webpack.nora.config.mjs', import.meta.url), 'utf8');
    const kernel = readContractFile(new URL('../public/scripts/nora-compat/st-kernel.js', import.meta.url), 'utf8');
    const index = readContractFile(new URL('../public/index.html', import.meta.url), 'utf8');
    const coreSource = readContractFile(new URL('../public/script.js', import.meta.url), 'utf8');
    const extensions = readContractFile(new URL('../public/scripts/extensions.js', import.meta.url), 'utf8');
    const runtimeAssetBuilder = readContractFile(new URL('../build/generate-nora-runtime-assets.mjs', import.meta.url), 'utf8');
    const duplicatePublicLibBundle = new URL('../public/dist/nora/lib.js', import.meta.url);
    const canonicalPublicLibBundle = new URL('../dist/_webpack/output/lib.js', import.meta.url);

    assert.match(config, /entry:\s*'\.\/public\/nora-entry\.js'/);
    assert.match(config, /'lib-core':\s*'\.\/public\/lib-core\.js'/);
    assert.doesNotMatch(
        config,
        /^\s*lib:\s*'\.\/public\/lib\.js'/m,
        'the standalone /lib.js runtime must not also be emitted into public/dist/nora',
    );
    assert.match(config, /filename:\s*'\[name\]\.js'/);
    assert.doesNotMatch(config, /core:\s*'\.\/public\/script\.js'/);
    assert.doesNotMatch(kernel, /dist\/nora\/core\.js/);
    assert.match(kernel, /__NORA_LOAD_MODULE__/);
    assert.match(kernel, /loadModule\(['"]\/script\.js['"]\)/);
    assert.match(index, /<script type="importmap">\{\{NORA_IMPORT_MAP\}\}<\/script>/);
    assert.doesNotMatch(index, /__NORA_INLINE_MANIFEST_PROMISE__/);
    assert.match(index, /module-shims\.js/, 'older WebViews need the locally bundled compatibility loader');
    assert.match(index, /normalized === 'dist\/nora\/module-shims\.js'.*namespace = 'compat-runtime'/, 'the compatibility loader must use the compat-runtime hash namespace');
    assert.match(index, /HTMLScriptElement\.supports\('importmap'\)/, 'native static import maps must bypass the compatibility parser');
    assert.match(index, /globalThis\.importShim\.addImportMap\(importMap\)/, 'unsupported WebViews must receive the same static import map');
    assert.match(index, /return specifier => import\(specifier\)/, 'native WebViews must use the browser module loader');
    assert.match(index, /resolve\(specifier => globalThis\.importShim\(specifier\)\)/, 'unsupported WebViews must retain the compatibility loader');
    assert.match(index, /legacy\.src = `\$\{globalThis\.__NORA_LEGACY_ASSET_BASE__\}\/dist\/nora\/legacy\.js`/);
    assert.match(index, /'scripts\/i18n\.js'/);
    assert.match(index, /__NORA_COMPATIBILITY_PRELUDE__[\s\S]*?\.map\(asset => `nora-module\/\$\{asset\}`\)/);
    const compatibilityPreludeLoad = index.indexOf('for (const specifier of compatibilityPreludeModules)');
    const runtimeEntryLoad = index.indexOf('await globalThis.__NORA_LOAD_MODULE__(entryUrl)', compatibilityPreludeLoad);
    assert.notEqual(compatibilityPreludeLoad, -1, 'startup must await compatibility prelude evaluation');
    assert.notEqual(runtimeEntryLoad, -1, 'startup must await runtime entry evaluation');
    assert.ok(compatibilityPreludeLoad < runtimeEntryLoad, 'the ST runtime entry must not race the compatibility prelude module graph');
    assert.doesNotMatch(index, /src="{{NORA_ASSET_BASE}}\/scripts\/i18n\.js"/);
    assert.doesNotMatch(coreSource, /dispatchEvent\(new Event\('nora:st-core-ready'\)\)/);
    assert.doesNotMatch(index, /__NORA_ST_CORE_READY__|nora:st-core-ready/);
    assert.match(coreSource, /await new Promise\(\(resolve\) => \{[\s\S]*?DOMContentLoaded/);
    assert.match(runtimeAssetBuilder, /collectManagedExtensionCoreBridges/);
    assert.match(runtimeAssetBuilder, /attachExtensionCoreBridges/);
    assert.match(runtimeAssetBuilder, /['"]\/scripts\/extensions\/regex\/index\.js['"]/, 'the critical regex runtime must ship in the initial module package');
    assert.match(runtimeAssetBuilder, /buildLegacyBundle/);
    assert.match(runtimeAssetBuilder, /attachLegacyAsset/);
    assert.match(runtimeAssetBuilder, /export async function buildRuntimeManifest/);
    assert.match(runtimeAssetBuilder, /attachCompiledModule\(manifest, 'lib-core\.js'/);
    assert.doesNotMatch(
        runtimeAssetBuilder,
        /const bundleNames = \[[^\]]*['"]lib\.js['"]/,
        'runtime asset generation must not recreate the duplicate dist/nora/lib.js bundle',
    );
    assert.equal(fs.existsSync(duplicatePublicLibBundle), false, 'the duplicate dist/nora/lib.js artifact must not ship');
    assert.equal(fs.existsSync(canonicalPublicLibBundle), true, 'the canonical /lib.js runtime artifact must still ship');
    assert.match(runtimeAssetBuilder, /CORE_LIBRARY_URL = '\/lib-core\.js'/);
    assert.match(index, /dist\/nora\/lib-core\.js/);
    assert.match(extensions, /normalized\.startsWith\('scripts\/extensions\/third-party\/'\)/);
    assert.match(extensions, /return `nora-module\/\$\{normalized\}`/);
    assert.match(extensions, /import\(url\.startsWith\('nora-module\/'\) \? url : new URL\(url, location\.origin\)\.href\)/);
    assert.doesNotMatch(extensions, /script\.src = url/, 'extension modules must reuse import-map packaged runtimes');
    assert.doesNotMatch(index, /\bcaches\.|indexedDB|nora-static-assets/, 'content-addressed immutable assets must have one browser cache authority');
    assert.doesNotMatch(index, /fetch\(globalThis\.__NORA_INLINE_MANIFEST_URL__/, 'module routing must be present before startup instead of fetched as a second wave');
    assert.match(index, /globalThis\.__NORA_VENDOR_ASSET_BASE__[\s\S]*'dist\/nora\/lib-core\.js'/);
    assert.doesNotMatch(index, /<link\s+rel="modulepreload"[^>]+dist\/nora\//);

    console.log('nora-production-bundle-contract=PASS');
}

// nora-core-execution-contract.mjs
{
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");

    const index = readContractFile(new URL('../public/index.html', import.meta.url), 'utf8');
    const entry = readContractFile(new URL('../public/nora-entry.js', import.meta.url), 'utf8');
    const kernel = readContractFile(new URL('../public/scripts/nora-compat/st-kernel.js', import.meta.url), 'utf8');
    const core = readContractFile(new URL('../public/script.js', import.meta.url), 'utf8');

    const directCoreImports = [index, entry, kernel]
        .flatMap((source, ownerIndex) => [...source.matchAll(/(?:import\s*\(|loadModule\()\s*(?:\/\*[^*]*\*\/\s*)?['"]\/script\.js['"]\s*\)/g)]
            .map(() => ['index.html', 'nora-entry.js', 'st-kernel.js'][ownerIndex]));

    assert.deepEqual(
        directCoreImports,
        ['st-kernel.js'],
        'the ST core must have exactly one explicit execution owner at the compatibility boundary',
    );
    assert.doesNotMatch(index, /__NORA_ST_CORE_READY__|nora:st-core-ready/, 'HTML cannot claim compatibility-core readiness');
    assert.doesNotMatch(kernel, /waitForCoreApi|CORE_READY_TIMEOUT_MS/, 'the compatibility boundary must execute the core instead of waiting for an external owner');
    assert.match(core, /globalThis\.SillyTavern\s*=\s*\{/);
    assert.match(core, /await firstLoadInit\(\)/);
    assert.match(kernel, /typeof st\?\.getContext !== 'function'/, 'the kernel must verify the API created by core evaluation');

    console.log('nora-core-execution-contract=PASS');
}

// nora-module-cycle-contract.mjs
{
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: path } = await import("node:path");
    const { fileURLToPath } = await import("node:url");

    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const read = relativePath => readContractFile(path.join(root, relativePath), 'utf8');

    const filters = read('public/scripts/filters.js');
    assert.doesNotMatch(filters, /from ['"]\.\/tags\.js['"]/, 'filters.js must not create a tags/filter module cycle');
    assert.doesNotMatch(filters, /fuzzySearchCategories\.groups/, 'FilterHelper must not retain Group search state');

    const script = read('public/script.js');
    assert.match(
        script,
        /new FilterHelper\(printCharactersDebounced,\s*\(\) => tag_map\)/,
        'the character filter must receive tag lookup without a static filters-to-tags import',
    );

    const powerUser = read('public/scripts/power-user.js');
    assert.doesNotMatch(
        powerUser,
        /from ['"]\.\/personas\.js['"]/,
        'power-user.js must not import personas.js and complete the filters/power-user/personas cycle',
    );

    const constants = read('public/scripts/constants.js');
    assert.match(
        constants,
        /export const persona_description_positions\s*=\s*\{/,
        'persona description positions must live in the dependency-free constants module',
    );

    const personas = read('public/scripts/personas.js');
    assert.doesNotMatch(
        personas,
        /export const personasFilter\s*=\s*new FilterHelper/,
        'personas.js must not instantiate FilterHelper while the circular module graph is evaluating',
    );
    assert.match(
        personas,
        /function getPersonasFilter\(\)/,
        'the persona filter must be initialized lazily on first runtime use',
    );

    const worldInfo = read('public/scripts/world-info.js');
    assert.doesNotMatch(
        worldInfo,
        /export const worldInfoFilter\s*=\s*new FilterHelper/,
        'world-info.js must not instantiate FilterHelper while the circular module graph is evaluating',
    );
    assert.match(
        worldInfo,
        /function getWorldInfoFilter\(\)/,
        'the world-info filter must be initialized lazily on first runtime use',
    );

    console.log('nora-module-cycle-contract=PASS');
}

// nora-relative-imports-contract.mjs
{
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: path } = await import("node:path");
    const { fileURLToPath } = await import("node:url");

    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const files = [];
    const excludedDirectories = new Set(['dist', 'lib', 'node_modules', 'vendor']);

    function collect(relativePath) {
        const absolutePath = path.join(root, relativePath);
        const stat = fs.statSync(absolutePath);
        if (stat.isDirectory()) {
            if (excludedDirectories.has(path.basename(relativePath))) return;
            for (const entry of fs.readdirSync(absolutePath)) collect(path.join(relativePath, entry));
            return;
        }
        if (/\.m?js$/.test(relativePath)) files.push(relativePath);
    }

    for (const entry of ['public', 'src', 'server.js']) collect(entry);

    const patterns = [
        /\bfrom\s+['"](\.[^'"]+)['"]/g,
        /\bimport\s+['"](\.[^'"]+)['"]/g,
        /\bimport\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g,
    ];
    const missing = [];

    for (const relativePath of files) {
        const source = readContractFile(path.join(root, relativePath), 'utf8');
        for (const pattern of patterns) {
            for (const match of source.matchAll(pattern)) {
                const specifier = match[1].replace(/[?#].*$/, '');
                const base = path.resolve(root, path.dirname(relativePath), specifier);
                const candidates = [base, `${base}.js`, `${base}.mjs`, `${base}.d.ts`, path.join(base, 'index.js')];
                if (!candidates.some(candidate => fs.existsSync(candidate))) {
                    missing.push(`${relativePath}: ${match[1]}`);
                }
            }
        }
    }

    assert.deepEqual(missing, [], `Missing relative imports:\n${missing.join('\n')}`);
    console.log(`nora-relative-imports-contract=PASS files=${files.length}`);
}

// nora-runtime-config-contract.mjs
{
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: path } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const { default: yaml } = await import("yaml");

    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const read = relativePath => readContractFile(path.join(root, relativePath), 'utf8');
    const parseConfig = relativePath => yaml.parse(read(relativePath));

    const defaultConfig = parseConfig('default/config.yaml');
    const commandLine = read('src/command-line.js');
    const configInit = read('src/config-init.js');
    const serverMain = read('src/server-main.js');
    const serverStartup = read('src/server-startup.js');
    const lifecycle = read('../../native_lifecycle.py');
    const packageJson = JSON.parse(read('package.json'));
    const helperRoot = path.resolve(root, '../../native-extensions/JS-Slash-Runner');
    const promptTemplateRoot = path.resolve(root, '../../native-extensions/ST-Prompt-Template');

    for (const config of [defaultConfig]) {
        assert.equal(config.browserLaunch.enabled, false, 'managed Nora runtime must never auto-open a browser');
        assert.equal(config.enableUserAccounts, false);
        assert.equal(config.enableDiscreetLogin, false);
        assert.equal(config.perUserBasicAuth, false);
        assert.equal(config.sso.autheliaAuth, false);
        assert.equal(config.sso.authentikAuth, false);

        for (const securityKey of [
            'whitelistMode',
            'whitelist',
            'basicAuthMode',
            'basicAuthUser',
            'disableCsrfProtection',
            'privateAddressWhitelist',
            'requestProxy',
        ]) {
            assert.notEqual(config[securityKey], undefined, `${securityKey} is a preserved security or network capability`);
        }

        for (const providerConfig of ['openai', 'mistral', 'ollama', 'claude', 'gemini']) {
            assert.notEqual(config[providerConfig], undefined, `${providerConfig} provider config must be preserved`);
        }
    }

    assert.equal(fs.existsSync(path.join(root, 'config.yaml')), false, 'runtime config is generated outside the tracked source tree');

    assert.doesNotMatch(commandLine, /browserLaunch|autorunHostname|autorunPortOverride|avoidLocalhost/);
    assert.match(commandLine, /getRuntimeUrl/);
    assert.doesNotMatch(serverMain, /import\(['"]open['"]\)|Launching in a browser/);
    assert.doesNotMatch(lifecycle, /--browserLaunchEnabled/);
    assert.match(lifecycle, /MANAGED_EXTENSIONS\s*=\s*\([\s\S]*['"]JS-Slash-Runner['"]/);
    assert.match(lifecycle, /MANAGED_EXTENSIONS\s*=\s*\([\s\S]*['"]ST-Prompt-Template['"]/);
    assert.equal(fs.existsSync(path.join(helperRoot, 'manifest.json')), true, 'managed runtime must bundle the card runtime manifest');
    assert.equal(fs.existsSync(path.join(helperRoot, 'dist/index.js')), true, 'managed runtime must bundle the card runtime script');
    assert.equal(fs.existsSync(path.join(helperRoot, 'dist/index.css')), true, 'managed runtime must bundle the card runtime styles');
    assert.equal(fs.existsSync(path.join(promptTemplateRoot, 'manifest.json')), true, 'managed runtime must bundle the EJS prompt-template manifest');
    assert.equal(fs.existsSync(path.join(promptTemplateRoot, 'dist/index.js')), true, 'managed runtime must bundle the EJS prompt-template runtime');
    assert.equal(packageJson.dependencies.open, undefined);

    assert.doesNotMatch(configInit, /newKey:\s*['"]browserLaunch\./);
    assert.doesNotMatch(configInit, /newKey:\s*['"]sso\./);

    for (const providerRouter of [
        'openAiRouter',
        'googleRouter',
        'anthropicRouter',
        'novelAiRouter',
        'openRouterRouter',
        'nanogptRouter',
        'chatCompletionsRouter',
        'textCompletionsRouter',
        'azureRouter',
        'volcengineRouter',
        'minimaxRouter',
        'hordeRouter',
        'koboldRouter',
    ]) {
        assert.match(serverStartup, new RegExp(`\\b${providerRouter}\\b`), `${providerRouter} must remain registered`);
    }

    console.log('nora-runtime-config-contract=PASS');
}

// nora-single-process-contract.mjs
{
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: path } = await import("node:path");
    const { fileURLToPath } = await import("node:url");

    const engineRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const appRoot = path.resolve(engineRoot, '..', '..');
    const repositoryRoot = path.resolve(appRoot, '..');
    const opsRoot = path.join(repositoryRoot, 'ops');
    const lifecycle = readContractFile(path.join(appRoot, 'native_lifecycle.py'), 'utf8');
    const runtime = readContractFile(path.join(opsRoot, 'scripts', 'runtime.sh'), 'utf8');
    const bringup = readContractFile(path.join(opsRoot, 'scripts', 'bringup-native.sh'), 'utf8');
    const provision = readContractFile(path.join(opsRoot, 'scripts', 'provision.sh'), 'utf8');

    assert.doesNotMatch(lifecycle, /sidecar/i, 'native lifecycle must remain a single-process Node runtime');
    assert.equal(fs.existsSync(path.join(appRoot, 'sidecar_service.py')), false, 'Python sidecar service must be removed');
    assert.equal(fs.existsSync(path.join(appRoot, 'native_runtime_contract.py')), false, 'obsolete sidecar contract store must be removed');
    assert.equal(fs.existsSync(path.join(engineRoot, 'plugins', 'nora-sidecar')), false, 'Node sidecar proxy plugin must be removed');

    assert.deepEqual(
        fs.readdirSync(appRoot).filter(name => name.endsWith('.py')).sort(),
        [
            'native_lifecycle.py',
            'native_model_config.py',
            'personality_service.py',
        ],
        'the application root may contain offline Story Profile modules but no Python web runtime',
    );
    assert.doesNotMatch(
        readContractFile(path.join(appRoot, 'story_profile_runtime/adapters/nora/cli.py'), 'utf8'),
        /HTTPServer|BaseHTTPRequestHandler|Flask|FastAPI|listen\s*\(/,
        'the Story Profile adapter must remain a one-shot command adapter, not a second web process',
    );
    assert.equal(fs.existsSync(path.join(appRoot, 'web')), false, 'the legacy Python web application must be removed');
    assert.equal(fs.existsSync(path.join(appRoot, 'story_profile_adapter.py')), false, 'the unused profile launcher must stay retired');
    assert.equal(fs.existsSync(path.join(engineRoot, 'src/nora-story-profile-checkpoint.js')), false, 'the unused checkpoint re-export must stay retired');
    assert.equal(fs.existsSync(path.join(appRoot, 'assets', 'fixtures', 'starter')), false, 'legacy Python starter fixtures must be removed');

    for (const removedPath of [
        'scripts/bringup.sh',
        'scripts/cutover.sh',
        'plugins/tavern-soul-reload',
    ]) {
        assert.equal(fs.existsSync(path.join(opsRoot, removedPath)), false, `${removedPath} must be removed with the legacy runtime`);
    }

    assert.doesNotMatch(runtime, /legacy|server\.py|runtime-mode|MODE=/i, 'runtime.sh must delegate only to the Node lifecycle');
    assert.match(runtime, /native_lifecycle\.py/, 'runtime.sh must preserve the Node lifecycle entry point');
    assert.doesNotMatch(bringup, /server\.py/i, 'bringup must not restore the legacy Python server');
    assert.match(bringup, /nora-instance\.py"\s+recover-existing/, 'bringup must resolve the configured instance before existing-only recovery');
    assert.doesNotMatch(provision, /server\.py/i, 'provisioning must not restore the legacy Python server');
    assert.match(provision, /nora-instance\.py"\s+initialize/, 'explicit provisioning must resolve the configured instance before initializing App identities');
    for (const retired of ['tavern_cli.py', 'native_tavern.py']) {
        assert.equal(fs.existsSync(path.join(opsRoot, 'scripts', retired)), false, 'retired direct-operation CLIs must not return');
    }
    assert.equal(fs.existsSync(path.join(appRoot, 'story_profile_runtime/adapters/nora/cli.py')), true, 'the canonical one-shot Story Profile adapter must be installed');
    assert.equal(fs.existsSync(path.join(appRoot, 'native_model_config.py')), true, 'Hermes model configuration must be preserved');
    assert.equal(
        fs.existsSync(path.join(appRoot, 'story_profile_runtime', 'manifest.json')),
        true,
        'the application archive must contain the generated Story Profile runtime',
    );
    assert.equal(fs.existsSync(path.join(appRoot, 'story_profile.py')), false, 'the obsolete duplicate profile core must be removed');
    assert.equal(fs.existsSync(path.join(appRoot, 'story_profile_reflection.py')), false, 'the obsolete duplicate reflection core must be removed');

    console.log('nora-single-process-contract=PASS');
}

// nora-native-sync-contract.mjs
{
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: path } = await import("node:path");

    const root = path.resolve(import.meta.dirname, '../../..');
    const lifecycle = readContractFile(path.join(root, 'native_lifecycle.py'), 'utf8');
    const runtimeScript = readContractFile(path.resolve(root, '../ops/scripts/runtime.sh'), 'utf8');

    assert.match(lifecycle, /sync\s*=\s*subparsers\.add_parser\("sync"\)/);
    assert.match(lifecycle, /sync\.add_argument\("--native-data-root"\)/);
    assert.match(lifecycle, /elif args\.command == "sync":\s*\n\s*result = runtime\.sync_assets\(args\.native_data_root\)/);
    assert.match(lifecycle, /\("src\/server-main\.js", "computeBrowserAssetManifest"\)/);
    assert.doesNotMatch(lifecycle, /\("src\/server-main\.js", "computeStaticAssetRelease"\)/);
    assert.match(runtimeScript, /install\|prepare\|start\|stop\|restart\|status\|sync/);
    assert.match(runtimeScript, /usage: runtime\.sh \{install\|prepare\|start\|stop\|restart\|status\|sync\}/);

    console.log('nora-native-sync-contract=PASS');
}

// nora-liveware-blocking-contract.mjs
{
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: path } = await import("node:path");
    const { default: process } = await import("node:process");
    const { fileURLToPath } = await import("node:url");

    const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const root = path.resolve(process.env.NORA_REGRESSION_SOURCE_ROOT || defaultRoot);
    const read = relative => readContractFile(path.join(root, relative), 'utf8');

    const script = read('public/script.js');
    const extensions = read('public/scripts/extensions.js');
    const personas = read('public/scripts/personas.js');
    const startupController = readContractFile(
        path.resolve(root, '../../native-extensions/nora-ui/startup-controller.js'),
        'utf8',
    );
    const worldController = readContractFile(
        path.resolve(root, '../../native-extensions/nora-ui/world-controller.js'),
        'utf8',
    );
    const characterController = readContractFile(
        path.resolve(root, '../../native-extensions/nora-ui/character-controller.js'),
        'utf8',
    );

    const firstLoadStart = script.indexOf('async function firstLoadInit()');
    const firstLoadEnd = script.indexOf('async function fixViewport()', firstLoadStart);
    const firstLoad = script.slice(firstLoadStart, firstLoadEnd);
    const generateStart = script.indexOf('export async function Generate(');
    const generateEnd = script.indexOf('\n/**', generateStart + 1);
    const generate = script.slice(generateStart, generateEnd === -1 ? undefined : generateEnd);

    assert.match(
        extensions,
        /const extensionActivationTasks = new Map\(\)/,
        'extension activation needs one in-flight task registry',
    );
    assert.match(
        extensions,
        /const existingActivation = extensionActivationTasks\.get\(name\)[\s\S]*activationBatch\.push\(existingActivation\)/,
        'concurrent activation paths must reuse the existing extension task',
    );
    assert.match(
        extensions,
        /extensionActivationTasks\.set\(name, activation\)/,
        'the extension task registry must own every activation',
    );
    assert.match(
        extensions,
        /extensionActivationTasks\.delete\(name\)/,
        'the extension task registry must release settled activations',
    );

    assert.match(firstLoad, /const tokenCacheInitialization = isNoraProduct\s*\? noraRuntimeReadyPromise\.then/);
    assert.match(firstLoad, /const criticalExtensionActivation = extensionActivationPlan[\s\S]*\? noraRuntimeReadyPromise\.then/);
    assert.match(
        firstLoad,
        /__NORA_GENERATION_PREREQUISITES_PROMISE__ = Promise\.all\(\[\s*tokenCacheInitialization,\s*criticalExtensionActivation,?\s*\]\)/,
        'generation must wait only for its token and extension prerequisites',
    );
    assert.match(generate, /await globalThis\.__NORA_GENERATION_PREREQUISITES_PROMISE__/);
    assert.doesNotMatch(
        firstLoad,
        /nora-deferred-core|__NORA_DEFERRED_CORE_PROMISE__/,
        'removed ST UI initializers must not survive as background work',
    );
    assert.doesNotMatch(
        generate,
        /await globalThis\.__NORA_DEFERRED_CORE_PROMISE__/,
        'first generation must not wait for locales, templates, avatars, or persona UI hydration',
    );

    assert.doesNotMatch(
        startupController,
        /scheduleWorldReload/,
        'a World activation event must not trigger a second authoritative World list request',
    );
    assert.doesNotMatch(
        worldController,
        /scheduleReload|reloadTimer/,
        'the retired delayed World-list refresh path must not remain as dead architecture',
    );
    assert.doesNotMatch(
        characterController,
        /for \(let index = 0; index < characters\.length; index \+= 1\)/,
        'opening the character library must not expand every full Runtime Card',
    );
    assert.match(
        characterController,
        /character\?\.shallow[\s\S]*resolveCharacter\(characterId\)/,
        'a character detail may expand only the selected shallow Runtime Card',
    );
    assert.match(
        startupController,
        /worldChanged:\s*\(\) => \{[\s\S]*setTimeout\(updateActiveWorldSummary, 0\)/,
        'World activation should refresh only the local active-World projection',
    );

    assert.match(
        personas,
        /updatePersonaDescription\(value, \{ syncUi = true \} = \{\}\)/,
        'the compatibility persona API must expose a headless update path',
    );
    assert.match(
        personas,
        /if \(syncUi\) countPersonaDescriptionTokens/,
        'headless World activation must not tokenize an invisible persona editor',
    );

    console.log('nora-liveware-blocking-contract=PASS');
}
