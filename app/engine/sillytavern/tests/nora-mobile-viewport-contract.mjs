// Static architecture contracts share immutable source reads within this process.
import fs from 'node:fs';
const contractText = new Map();
function readContractFile(file, options) {
    if (options !== 'utf8') return fs.readFileSync(file, options);
    const key = file instanceof URL ? file.href : String(file);
    if (!contractText.has(key)) contractText.set(key, fs.readFileSync(file, options));
    return contractText.get(key);
}

// nora-ui-shell-contract.mjs
{
    const { default: fs } = await import("node:fs");
    const { default: path } = await import("node:path");
    const { default: process } = await import("node:process");
    const { createRequire } = await import("node:module");

    const [htmlPath = 'public/index.html', noraUiPath = '../../native-extensions/nora-ui/index.js'] = process.argv.slice(2);
    if (!htmlPath || !noraUiPath) {
        throw new Error('Usage: node nora-mobile-viewport-contract.mjs <index.html> <nora-ui-index.js>');
    }

    const stRoot = process.env.ST_ROOT || path.resolve(path.dirname(htmlPath), '..');
    const require = createRequire(path.join(stRoot, 'package.json'));
    const { load } = require('cheerio');
    const html = readContractFile(htmlPath, 'utf8');
    const noraUi = readContractFile(noraUiPath, 'utf8');
    const noraUiRoot = path.dirname(noraUiPath);
    const noraCss = readContractFile(path.join(noraUiRoot, 'style.css'), 'utf8');
    const dialogController = readContractFile(path.join(noraUiRoot, 'dialog-controller.js'), 'utf8');
    const modelController = readContractFile(path.join(noraUiRoot, 'model-controller.js'), 'utf8');
    const characterController = readContractFile(path.join(noraUiRoot, 'character-controller.js'), 'utf8');
    const worldbookController = readContractFile(path.join(noraUiRoot, 'worldbook-controller.js'), 'utf8');
    const activationLifecycle = readContractFile(path.join(noraUiRoot, 'activation-lifecycle.js'), 'utf8');
    const messageViewAdapter = readContractFile(path.join(noraUiRoot, 'st-message-view-adapter.js'), 'utf8');
    const messageController = readContractFile(path.join(noraUiRoot, 'message-controller.js'), 'utf8');
    const worldController = readContractFile(path.join(noraUiRoot, 'world-controller.js'), 'utf8');
    const capabilityController = readContractFile(path.join(noraUiRoot, 'card-capability-controller.js'), 'utf8');
    const worldCreationController = readContractFile(path.join(noraUiRoot, 'world-creation-controller.js'), 'utf8');
    const panelController = readContractFile(path.join(noraUiRoot, 'panel-controller.js'), 'utf8');
    const shellController = readContractFile(path.join(noraUiRoot, 'shell-controller.js'), 'utf8');
    const startupController = readContractFile(path.join(noraUiRoot, 'startup-controller.js'), 'utf8');
    const messageAdapter = readContractFile(path.join(stRoot, 'public/scripts/nora-adapters/st-message-adapter.js'), 'utf8');
    const cardAdapter = readContractFile(path.join(stRoot, 'public/scripts/nora-adapters/st-card-adapter.js'), 'utf8');
    const worldbookAdapter = readContractFile(path.join(stRoot, 'public/scripts/nora-adapters/st-worldbook-adapter.js'), 'utf8');
    const modelAdapter = readContractFile(path.join(stRoot, 'public/scripts/nora-adapters/st-model-adapter.js'), 'utf8');
    const worldRuntime = readContractFile(path.join(stRoot, 'public/scripts/nora-worlds/world-core-runtime.js'), 'utf8');
    const noraEntry = readContractFile(path.join(stRoot, 'public/nora-entry.js'), 'utf8');
    const noraRuntime = readContractFile(path.join(stRoot, 'public/scripts/nora-runtime/index.js'), 'utf8');
    const noraManifest = JSON.parse(readContractFile(path.join(noraUiRoot, 'manifest.json'), 'utf8'));
    const $ = load(html);

    if (!/#nora-panel-toggle\s*\{[^}]*margin-left:\s*auto;[^}]*\}/s.test(noraCss)) {
        throw new Error('The responsive right-panel toggle must stay anchored to the right when the left toggle is hidden.');
    }
    if (!/#nora-panel-toggle\s*\{[^}]*margin-left:\s*auto;[^}]*\}/s.test(html)) {
        throw new Error('The early shell must keep the right-panel toggle anchored before the full Nora stylesheet loads.');
    }

    for (const manualVersionedAsset of [
        '/dist/nora/entry.js?v=',
        '/scripts/extensions/third-party/nora-ui/index.js?v=',
        '/scripts/extensions/third-party/nora-ui/style.css?v=',
    ]) {
        if (html.includes(manualVersionedAsset)) throw new Error(`Nora assets must rely on no-store delivery instead of manual cache versions: ${manualVersionedAsset}`);
    }
    if (/nora-runtime\/index\.js\?v=/.test(noraEntry) || /NORA_UI_URL\s*=\s*[^;]+\?v=/.test(noraRuntime) || [noraManifest.js, noraManifest.css].some((value) => String(value).includes('?v='))) {
        throw new Error('Nora runtime and extension assets must not require manual cache-version edits.');
    }

    function getNamedFunction(source, name) {
        const match = new RegExp(`(?:async\\s+)?function\\s+${name}\\b`).exec(source);
        if (!match) throw new Error(`Nora UI must define ${name}.`);
        const openBrace = source.indexOf('{', match.index);
        let depth = 0;
        for (let index = openBrace; index < source.length; index++) {
            if (source[index] === '{') depth++;
            if (source[index] === '}' && --depth === 0) return source.slice(match.index, index + 1);
        }
        throw new Error(`Nora UI has an unterminated ${name}.`);
    }

    const bodyClasses = new Set(($('body').attr('class') || '').split(/\s+/).filter(Boolean));
    if (!bodyClasses.has('nora-booting')) {
        throw new Error('Nora must suppress incomplete UI during the initial paint.');
    }

    for (const criticalSignal of [
        'body.nora-booting #nora-layout > *',
        'body.nora-booting #nora-boot-buffer',
        'body.nora-world-opening #nora-world-buffer',
        'body.nora-runtime-preparing #nora-world-buffer',
        'body.nora-world-opening #nora-empty',
        'body.nora-runtime-preparing #nora-empty',
        '@media (prefers-reduced-motion: reduce)',
        '.nora-empty.hidden',
        'body.nora-product > #sheld',
    ]) {
        if (!html.includes(criticalSignal)) {
            throw new Error(`Nora critical CSS must prevent first-paint UI leakage: ${criticalSignal}`);
        }
    }

    const prepareShell = getNamedFunction(shellController, 'prepareShell');
    if (prepareShell.includes('finishBootScreen()')) {
        throw new Error('Runtime preparation must not own the authoritative-summary reveal transition.');
    }

    const finishBootScreen = getNamedFunction(startupController, 'finishBootScreen');
    if (!finishBootScreen.includes("classList.remove('nora-booting')")) {
        throw new Error('The completed World activation must reveal the Nora UI.');
    }
    if (!finishBootScreen.includes('performanceReporter.hydrateShell(')) {
        throw new Error('Runtime hydration must preserve the earlier visible-shell timing.');
    }

    const failEarlyShell = getNamedFunction(html, 'failEarlyShell');
    for (const signal of ["classList.add('nora-boot-failed')", 'retry.hidden = false', "name: 'shell-bootstrap-failed'"]) {
        if (!failEarlyShell.includes(signal)) throw new Error(`A failed bootstrap must expose a recoverable error: ${signal}`);
    }
    if ($('#nora-boot-retry').length !== 1 || !$('#nora-boot-retry').prop('hidden')) {
        throw new Error('The boot buffer must contain one initially hidden retry control.');
    }
    const revealEarlyShell = getNamedFunction(html, 'reveal');
    for (const signal of ["classList.add('nora-shell-visible')", "classList.remove('nora-booting')", "name: 'shell-visible'", "source: 'world-summary'"]) {
        if (!revealEarlyShell.includes(signal)) throw new Error(`The compact authoritative shell reveal is incomplete: ${signal}`);
    }
    if (!html.includes("const shellPromise = globalThis.__NORA_SHELL_DATA_PROMISE__") || !/shellPromise\.then\(\(shell\) => \{[\s\S]*render\(shell\)[\s\S]*reveal\(\)/.test(html)) {
        throw new Error('The shell must reveal only after authoritative World summaries arrive.');
    }

    const finalizeUi = getNamedFunction(startupController, 'finalizeUi');
    if (!finalizeUi.includes('finishBootScreen()') || !finalizeUi.includes("classList.add('nora-app-ready')") || finalizeUi.includes('nora-runtime-ready')) {
        throw new Error('Nora must reveal the application shell without claiming that World-dependent runtime work is ready.');
    }
    const markRuntimeReady = getNamedFunction(startupController, 'markRuntimeReady');
    if (!markRuntimeReady.includes("classList.add('nora-runtime-ready')") || !markRuntimeReady.includes("new Event('nora:runtime-ready')")) {
        throw new Error('Nora must retain one explicit runtime-ready transition for compatibility extensions.');
    }
    const reportStartupUsable = getNamedFunction(startupController, 'reportStartupUsable');
    if (!/const worldListReady = Boolean\([\s\S]*if \(worldListReady\) \{[\s\S]*mode: activeWorld \? 'active-world' : 'world-list'[\s\S]*dispatchEvent\(new Event\('nora:usable'\)\)/.test(reportStartupUsable)) {
        throw new Error('Nora must treat the interactive World list as usable without requiring an active World.');
    }
    if (!/attempt = runHydration\(\)[\s\S]*transition\('finalizing'\)[\s\S]*return finalize\(\)/.test(activationLifecycle)) {
        throw new Error('Final runtime activation must wait for the shared UI hydration run.');
    }
    if (!activationLifecycle.includes('mount: runMount') || !activationLifecycle.includes("state: () => currentState")) {
        throw new Error('Nora startup must expose one explicit, observable mount-to-ready lifecycle.');
    }
    if (startupController.includes('setInterval(') || startupController.includes('readinessTimer')) {
        throw new Error('Nora startup must be driven by runtime readiness instead of polling character state.');
    }
    const startUi = getNamedFunction(startupController, 'start');
    if (startUi.indexOf('activation.mount()') > startUi.indexOf('state.whenReady()')) {
        throw new Error('Nora must bind its shell before waiting for the compatibility runtime to become ready.');
    }

    const requiredShellIds = [
        'nora-boot-buffer',
        'nora-world-buffer',
        'nora-world-buffer-title',
        'nora-runtime-progress-fill',
        'nora-runtime-progress-step',
        'nora-runtime-progress-detail',
        'nora-runtime-progress-actions',
        'nora-runtime-back',
        'nora-rail-toggle',
        'nora-panel-toggle',
        'nora-scrim',
        'nora-new-world',
        'nora-composer',
        'nora-composer-notice',
        'nora-toast',
        'nora-input',
        'nora-action',
        'nora-character-import',
        'nora-chat',
        'nora-world-list',
    ];

    const missing = requiredShellIds.filter((id) => $(`#${id}`).length !== 1);
    if (missing.length) {
        throw new Error(`Nora early shell is missing required event nodes: ${missing.join(', ')}`);
    }
    if ($('#nora-runtime-retry').length || html.includes("getElementById('nora-runtime-retry')")) {
        throw new Error('Runtime preparation must not present a retry control while loading can still continue.');
    }

    const bootBuffer = $('#nora-boot-buffer');
    const worldBuffer = $('#nora-world-buffer');
    if (bootBuffer.find('img').length || worldBuffer.find('img').length) {
        throw new Error('Nora buffers must use the typographic mark without image assets.');
    }
    if (!bootBuffer.text().includes('tavern') || !bootBuffer.text().includes('故事即将开始') || !worldBuffer.text().includes('正在加载酒馆组件')) {
        throw new Error('Initial and World buffers must expose the shared Nora loading language.');
    }
    if (!html.includes('animation: nora-buffer-reveal 1ms linear 120ms forwards')) {
        throw new Error('World buffer must wait 120ms before appearing to avoid short-operation flashes.');
    }
    for (const progressSignal of [
        "requestRuntime('shell-visible')",
        "window.addEventListener('nora:runtime-ready'",
        'module-loader-ready',
        'legacy-libs-loaded',
        'nora-context-ready',
        '4_000',
        '10_000',
        '30_000',
    ]) {
        if (!html.includes(progressSignal)) throw new Error(`Runtime preparation feedback is incomplete: ${progressSignal}`);
    }
    const queueWorldSelection = getNamedFunction(worldController, 'queueSelection');
    for (const signal of ['current.name || tr("正在进入世界")', 'current.showBuffer !== false', "setAttribute('aria-hidden', 'false')", "setAttribute('aria-hidden', 'true')", 'void stopFollowingLatest()']) {
        if (!queueWorldSelection.includes(signal)) throw new Error(`World buffer lifecycle is incomplete: ${signal}`);
    }
    if (queueWorldSelection.includes('.critical-extensions') || queueWorldSelection.includes('__NORA_CRITICAL_EXTENSIONS_PROMISE__')) {
        throw new Error('World activation must not wait for compatibility extensions before exposing the real chat.');
    }
    if (queueWorldSelection.includes('await stopFollowingLatest()')) {
        throw new Error('World switching must not keep the loading buffer open while rich-card layout observers settle.');
    }
    const headlessExtensionHost = $('#extensions_settings');
    if (headlessExtensionHost.length !== 1 || !headlessExtensionHost.prop('hidden') || !headlessExtensionHost.hasClass('nora-headless-extension-host')) {
        throw new Error('Nora must preserve one hidden extension host for compatibility runtimes without restoring the ST settings UI.');
    }

    for (const removedLegacySurface of ['#character_context_menu', '#nora-character-runtime', '#rightNavHolder', '#options', '#options_button', '#send_but', '#mes_stop']) {
        if ($(removedLegacySurface).length) {
            throw new Error(`Nora must physically remove the legacy ST surface: ${removedLegacySurface}`);
        }
    }

    const headlessChatHost = $('#sheld.nora-headless-chat-host');
    if (headlessChatHost.length !== 1 || !headlessChatHost.prop('hidden') || $('#chat', headlessChatHost).length !== 1 || $('#send_textarea', headlessChatHost).length !== 1) {
        throw new Error('Nora must preserve only the minimal hidden ST chat runtime required by generation and complex-card macros.');
    }

    if (!$('#nora-send').prop('disabled')) {
        throw new Error('The empty early-shell send button must be disabled.');
    }

    if (!/function ensureLayoutContract\(layout\)/.test(shellController)) {
        throw new Error('Nora UI must repair an existing early shell before binding events.');
    }

    const bindLayoutEvents = getNamedFunction(shellController, 'bindLayoutEvents');
    if (!bindLayoutEvents.includes("select('#nora-chat').addEventListener('click', handlers.handleMessageAction, { capture: true })")) {
        throw new Error('Nora message actions must be captured before the hidden ST chat runtime can stop click propagation.');
    }

    if (/recentChats|messageCount\s*<\s*2/.test(worldRuntime)) {
        throw new Error('The World runtime must not infer product Worlds from recent-chat heuristics.');
    }

    if (!/worldRuntime\.activate\(current\.id\)/.test(worldController) || /beforeRender|prepareWorldCapabilities/.test(worldController)) {
        throw new Error('Nora UI must activate Worlds through one transactional World runtime interface without threading render callbacks.');
    }

    for (const privateBinding of ['data-character=', 'data-chat=']) {
        if (worldController.includes(privateBinding)) throw new Error(`World DOM must not expose an ST binding: ${privateBinding}`);
    }
    if (!html.includes('#nora-chat .mes:not([data-nora-reasoning-ready="true"]) .mes_reasoning_details')) {
        throw new Error('Critical CSS must suppress undecorated native reasoning before the Nora message view is ready.');
    }
    if (!html.includes('#nora-chat .mes_buttons') || !html.includes('#nora-chat .mes_edit_buttons')) {
        throw new Error('Critical CSS must suppress native message controls before the deferred Nora stylesheet loads.');
    }

    for (const signal of ['const showToast = (message, options) => dialogs.toast(message, options);', 'const confirmAction = (options) => dialogs.confirm(options);', 'shellController.installMessageApi(']) {
        if (!noraUi.includes(signal)) throw new Error(`Nora must own the product message surface: ${signal}`);
    }
    for (const signal of ['__NORA_CONFIRM_CHARACTER_REGEX__', '__NORA_MESSAGES__', '__NORA_PREPARE_ST_POPUP__']) {
        if (!shellController.includes(signal)) throw new Error(`Nora shell must install the product message bridge: ${signal}`);
    }
    for (const signal of ['dialogs.notice({', 'function showSendError(']) {
        if (!messageController.includes(signal)) throw new Error(`The message controller must own composer errors: ${signal}`);
    }
    for (const signal of ['function toast(', 'function notice(', 'function confirm(']) {
        if (!dialogController.includes(signal)) throw new Error(`The Nora dialog controller must implement the product message surface: ${signal}`);
    }

    for (const signal of ['data-world-remove', 'async function deleteWorld(', 'worldRuntime.previewWorldDeletion(worldId)', 'worldRuntime.remove(worldId, { expectedPlan: preview.token })', 'confirmAction({', "tone: 'danger'"]) {
        if (!worldController.includes(signal)) throw new Error(`World deletion must use the v2 World Runtime command: ${signal}`);
    }

    for (const signal of [
        'function capabilities(',
        'async function prompt(',
        'promptPromises',
        '角色卡增强',
        '界面显示、变量更新和剧情运行',
    ]) {
        if (!capabilityController.includes(signal)) throw new Error(`Complex-card capabilities must use Nora authorization: ${signal}`);
    }
    for (const signal of ['__NORA_CONFIRM_CHARACTER_CAPABILITIES__', '__NORA_CONFIRM_CHARACTER_REGEX__']) {
        if (!shellController.includes(signal)) throw new Error(`Nora shell must expose complex-card authorization to compatibility runtimes: ${signal}`);
    }

    for (const signal of [
        'helper.enabled.characters',
        'current.regex?.allowCharacter?.(character)',
        'markCharacterCapabilitiesPrompted',
        'enableCharacterCapabilities',
    ]) {
        if (!cardAdapter.includes(signal)) throw new Error(`The ST card adapter must preserve complex-card authorization: ${signal}`);
    }

    if (!html.includes('<title>Tavern</title>') || !html.includes('{{NORA_SHELL_ASSET_BASE}}/tavern-icon-dbf4ecbd54ec.png')) {
        throw new Error('The Nora shell must own the page title and use the release-owned compact application icon.');
    }

    const hydrateUi = getNamedFunction(startupController, 'hydrateUi');
    for (const forbiddenStartupWork of ['openInitialWorld', 'restoreInitialWorld', 'worldRuntime.activate', 'worldRuntime.ensureReady']) {
        if (startupController.includes(forbiddenStartupWork)) throw new Error(`Nora startup must stop at the World list instead of running ${forbiddenStartupWork}.`);
    }
    if (!hydrateUi.includes('await loadWorlds();') || !hydrateUi.includes("mode: 'world-list'") || !hydrateUi.includes('await consumeEarlyIntent();')) {
        throw new Error('Nora startup must hydrate the World list and consume only explicit early user actions.');
    }
    const consumeEarlyIntent = getNamedFunction(startupController, 'consumeEarlyIntent');
    if (!consumeEarlyIntent.includes("pendingAction?.name === 'world'") || !consumeEarlyIntent.includes('await openWorldById(')) {
        throw new Error('A World may be opened during startup only when the user explicitly selected it.');
    }
    if (!finalizeUi.includes('markRuntimeReady();') || !finalizeUi.includes('reportStartupUsable();')) {
        throw new Error('The interactive World-list shell must release runtime readiness without opening a World.');
    }

    const earlyActions = ['profile', 'worldbook', 'model', 'archive'];
    const missingEarlyActions = earlyActions.filter((action) => $(`[data-early-action="${action}"]`).length !== 1);
    if (missingEarlyActions.length) {
        throw new Error(`Nora early shell has unqueued panel actions: ${missingEarlyActions.join(', ')}`);
    }

    if (html.includes('声音与 TTS')) {
        throw new Error('Disabled TTS must not appear as a dead early-shell button.');
    }

    for (const signal of ['pendingAction: null', 'pendingSend: false', "target?.closest('#nora-new-world')", 'state.pendingSend = true']) {
        if (!html.includes(signal)) throw new Error(`Nora early shell is missing interaction queue signal: ${signal}`);
    }
    if ($('#nora-action').attr('disabled') === undefined || $('#nora-action').attr('aria-haspopup') !== 'menu') {
        throw new Error('The format menu must stay disabled until its real handler is mounted.');
    }

    for (const signal of ['function consumeEarlyIntent()', 'await consumeEarlyIntent()', "button.disabled = !generating", 'Failed to open world', 'Failed to import a World through World Core v2']) {
        if (!(noraUi + messageController + worldController + worldCreationController + startupController).includes(signal)) throw new Error(`Nora UI is missing click recovery signal: ${signal}`);
    }

    const newWorldSheet = getNamedFunction(worldCreationController, 'openNewWorldSheet');
    for (const signal of ['data-world-kind="blank"', 'data-world-source="local"', 'World Core', 'nora-character-import']) {
        if (!newWorldSheet.includes(signal)) throw new Error(`New World entry is missing its World Core v2 import binding: ${signal}`);
    }
    for (const removedSignal of ['data-world-source="library"', 'openWorldLibrarySheet', 'activateCreatedWorld', 'worldRuntime.create(']) {
        if (worldCreationController.includes(removedSignal)) throw new Error(`The browser must not retain the legacy World creation transaction: ${removedSignal}`);
    }
    for (const signal of ['openBlankWorldSheet', 'worldRuntime.createBlank', 'refreshWorldsAfterCommit']) {
        if (!worldCreationController.includes(signal)) throw new Error(`Blank World creation must use the World Core v2 command: ${signal}`);
    }

    const committedWorldRefresh = getNamedFunction(worldCreationController, 'refreshWorldsAfterCommit');
    for (const signal of ['loadWorlds({ force: true })', 'refresh()', '页面刷新失败，请重新载入']) {
        if (!committedWorldRefresh.includes(signal)) throw new Error(`Committed World changes need truthful refresh recovery: ${signal}`);
    }

    const characterImport = getNamedFunction(worldCreationController, 'handleCharacterImport');
    for (const signal of ['worldRuntime.importCard', 'idempotencyKey', 'refreshWorldsAfterCommit(tr("角色卡已导入"))', 'openCreatedWorld(importedWorldId']) {
        if (!characterImport.includes(signal)) throw new Error(`Character import must use the one World Core v2 transaction: ${signal}`);
    }
    if (worldCreationController.includes('rememberLastWorld(world.id)')) {
        throw new Error('A newly created World must become the resume target only after its activation succeeds.');
    }
    for (const obsoleteSignal of ['runtime.importCharacter', 'characterController.findDuplicate', 'activateCreatedWorld', 'capabilities.prepare(', 'capabilities.wait(']) {
        if (characterImport.includes(obsoleteSignal)) {
            throw new Error(`Character import UI must delegate Runtime Card readiness to World Runtime: ${obsoleteSignal}`);
        }
    }

    const characterLibrary = getNamedFunction(characterController, 'openLibrary');
    // T-07 requires full images. Controller output for all densities and the real
    // user-scoped image route are exercised in nora-library-script-ui.test.mjs.
    for (const signal of ['世界卡库', 'groups()', 'nora-card-waterfall', '/characters/', 'character?.shallow', 'resolveCharacter(characterId)', 'openSheet(characterId, true)']) {
        if (!characterLibrary.includes(signal)) throw new Error(`The character-card library must use imported card artwork: ${signal}`);
    }
    for (const blockingSignal of ['cards.resolveCharacter', 'for (let index = 0; index < characters.length', 'Promise.all']) {
        if (characterLibrary.includes(blockingSignal)) {
            throw new Error(`Opening the character-card library must not hydrate the complete collection: ${blockingSignal}`);
        }
    }
    if (characterLibrary.includes('worldRuntime.create')) {
        throw new Error('Browsing the character library must not create a World.');
    }

    if (characterLibrary.includes('data-library-delete')) {
        throw new Error('Card deletion belongs in explicit detail management, not the browsing tile.');
    }

    const characterSheet = getNamedFunction(characterController, 'openSheet');
    for (const signal of ["characterField(character, 'first_mes')", 'worldbookCount', 'nora-character-overview', 'data-back-character-library', 'openLibrary', 'data-library-delete', 'deleteGroup', 'nora-library-management']) {
        if (!characterSheet.includes(signal)) throw new Error(`Character-card details must expose meaningful complex-card information: ${signal}`);
    }

    const personaSheet = getNamedFunction(panelController, 'openPersona');
    if (!personaSheet.includes('worldRuntime.updateActive')) {
        throw new Error('Editing My Character must update the active World Persona.');
    }

    const characterEditor = getNamedFunction(characterController, 'openEditor');
    for (const signal of ['nora-character-form', 'name="name"', 'name="description"', 'name="personality"', 'cards.updateCharacter', 'reloadWorlds()']) {
        if (!characterEditor.includes(signal)) throw new Error(`Resident-character editing must use an editable Nora form: ${signal}`);
    }
    for (const signal of ['class="nora-form" autocomplete="off"', 'name="name"', 'autocomplete="off"', 'autocorrect="off"', 'spellcheck="false"']) {
        if (!personaSheet.includes(signal)) throw new Error(`My Character must suppress browser test-value suggestions: ${signal}`);
    }

    const renderPanel = getNamedFunction(panelController, 'render');
    for (const signal of ['常驻角色', '世界书', 'worldbookSummary(character, worldbookEditing)', 'class="pSection', 'pHeadFold', 'pFoldBody', 'data-edit-section="cast"', 'data-cast-edit', 'openCharacterEditor', 'data-edit-section="worldbook"', 'data-worldbook-kind', 'data-worldbook-edit-kind', 'worldbookController.openEntryEditor', 'castEditing', 'worldbookEditing', 'castFolded', 'worldSettingsFolded', '文本模型', '切换 / 管理']) {
        if (!renderPanel.includes(signal)) throw new Error(`The Nora panel must expose World Settings using Python Tavern semantics: ${signal}`);
    }
    for (const removedSignal of ['世界书库', 'data-edit-section="settings"', 'worldSettingsEditing']) {
        if (renderPanel.includes(removedSignal)) throw new Error(`The Nora panel must remove obsolete edit/library UI: ${removedSignal}`);
    }
    for (const removedSignal of ['nora-panel-section', 'nora-section-head', 'nora-cast-card', '<span>角色卡</span>', '<span>登场角色</span>', '<span>世界设定</span>']) {
        if (renderPanel.includes(removedSignal)) throw new Error(`The Nora panel must not retain the replaced ST-style panel shell: ${removedSignal}`);
    }
    if (renderPanel.includes('导入登场角色')) {
        throw new Error('Importing a character must only appear inside New World creation, not in the right panel.');
    }
    for (const signal of ['常驻设定', '触发设定']) {
        if (!worldbookController.includes(signal)) throw new Error(`World Settings must use the accepted Nora terminology: ${signal}`);
    }

    const worldScenario = getNamedFunction(worldbookController, 'scenario');
    for (const signal of ['world.metadata?.scenario', "characterField(character, 'scenario')"]) {
        if (!worldScenario.includes(signal)) throw new Error(`World background must preserve ST Scenario fallback behavior: ${signal}`);
    }

    const currentCast = getNamedFunction(panelController, 'currentCast');
    if (!currentCast.includes('hasCharacterProfile(character)')) {
        throw new Error('The resident-character panel must not classify an empty Runtime Card as a resident character.');
    }
    for (const signal of ['currentCharacter()', 'readState().activeCharacterId']) {
        if (!currentCast.includes(signal)) throw new Error(`Resident-character editing must resolve through active runtime state: ${signal}`);
    }
    for (const leakedBinding of ['world.character', 'world.characterId', 'world.chatId']) {
        if (currentCast.includes(leakedBinding)) throw new Error(`The product World model must not leak an ST binding into the panel: ${leakedBinding}`);
    }

    const hasCharacterProfile = getNamedFunction(panelController, 'hasCharacterProfile');
    for (const signal of ['hasWorldCardSummary(activeWorldModel()?.storyContext)', 'removed_card_fields', "['description', 'personality', 'scenario']"]) {
        if (!hasCharacterProfile.includes(signal)) throw new Error('World-card summaries must stay out of cast; legacy character fields and explicit removals remain supported.');
    }

    const worldbookSummary = getNamedFunction(worldbookController, 'summary');
    for (const signal of ['data-worldbook-kind="scenario"', 'data-worldbook-edit-kind="scenario"', "panelItems(alwaysOn, 'always', canEditEntries)", "panelItems(triggered, 'triggered', canEditEntries)", 'is-always', 'is-triggered', 'class="loreTitle"', 'data-add-world-setting']) {
        if (!worldbookSummary.includes(signal)) throw new Error(`The Worldbook panel must render compact drill-down summaries: ${signal}`);
    }
    for (const signal of ['const canEditEntries = editing;', '添加第一条设定']) {
        if (!worldbookSummary.includes(signal)) throw new Error(`World settings must expose editing and add-setting through their controller: ${signal}`);
    }
    if (worldbookSummary.includes('loreSummary(') || worldbookSummary.includes('entry.content')) {
        throw new Error('Compact Worldbook rows must display titles only.');
    }
    for (const removedSignal of ['namedBindings', 'namedHtml', 'data-worldbook-kind="library"']) {
        if (worldbookSummary.includes(removedSignal)) throw new Error(`Worldbook summaries must not append binding names as entries: ${removedSignal}`);
    }

    const panelLoreItems = getNamedFunction(worldbookController, 'panelItems');
    for (const signal of ['entryTitle(entry)', 'class="loreTitle"', 'data-worldbook-edit-kind="embedded"', 'icons.edit']) {
        if (!panelLoreItems.includes(signal)) throw new Error(`Compact Worldbook entries must derive their visible title consistently: ${signal}`);
    }
    for (const removedSignal of ['entry.content', 'worldbookEntryKeys(entry)', 'loreSummary(']) {
        if (panelLoreItems.includes(removedSignal)) throw new Error(`Compact Worldbook entries must not expose content previews: ${removedSignal}`);
    }

    const worldbookDetail = getNamedFunction(worldbookController, 'openEntryDetail');
    for (const signal of ['进入方式', '完整内容', 'entryKeys(entry)', 'isAlwaysOn(entry)']) {
        if (!worldbookDetail.includes(signal)) throw new Error(`Worldbook detail must preserve insertion semantics: ${signal}`);
    }
    if (worldbookDetail.includes("kind === 'library'")) {
        throw new Error('Worldbook details must not retain the removed library routing branch.');
    }

    const worldbookSheet = getNamedFunction(worldbookController, 'open');
    for (const signal of ['世界书', '世界背景', '世界书内容', '常驻设定', '触发设定', 'data-edit-scenario', 'data-embedded-book', 'data-worldbook']) {
        if (!worldbookSheet.includes(signal)) throw new Error(`World Settings must preserve the ST binding while using Nora semantics: ${signal}`);
    }
    for (const removedSignal of ['世界书库', 'nora-chat-worldbook', 'getWorldInfoNames', 'chatMetadata.world_info']) {
        if (worldbookSheet.includes(removedSignal)) throw new Error(`The visible Worldbook library must be removed: ${removedSignal}`);
    }

    const scenarioEditor = getNamedFunction(worldbookController, 'editScenario');
    for (const signal of ['worldbook.saveWorldScenario', 'onChanged()']) {
        if (!scenarioEditor.includes(signal)) throw new Error(`World background editing must persist through ST chat metadata: ${signal}`);
    }
    for (const signal of ['current.chatMetadata.scenario', 'delete current.chatMetadata.scenario', 'current.saveMetadata()']) {
        if (!worldbookAdapter.includes(signal)) throw new Error(`The Worldbook adapter must preserve ST Scenario persistence: ${signal}`);
    }

    const entryEditor = getNamedFunction(worldbookController, 'editEntry');
    for (const signal of ["mode === 'constant'", "mode === 'trigger'", '!nextKeys.length', 'patch.constant', 'worldbook.saveWorldbookEntry(name, book, id, patch, worldId)']) {
        if (!entryEditor.includes(signal)) throw new Error(`Worldbook editing must preserve ST entry semantics: ${signal}`);
    }

    const bookEntries = getNamedFunction(worldbookController, 'renderEntries');
    for (const signal of ['entryTitle(entry)', '[tr("常驻设定"), \'always\'', '[tr("触发设定"), \'triggered\'', 'data-view-entry', 'renderEntryDetail']) {
        if (!bookEntries.includes(signal)) throw new Error(`Worldbook lists must be title-only drill-down rows: ${signal}`);
    }
    if (bookEntries.includes('entry.content')) {
        throw new Error('The Worldbook entry list must not render full content before opening details.');
    }

    const bookEntryDetail = getNamedFunction(worldbookController, 'renderEntryDetail');
    for (const signal of ['进入方式', '完整内容', 'entry.content', 'data-back-entries']) {
        if (!bookEntryDetail.includes(signal)) throw new Error(`Worldbook details must retain complete entry information: ${signal}`);
    }

    const modelSheet = getNamedFunction(modelController, 'open');
    for (const signal of [
        'projectTextModelChoices(settings())',
        'projectTextModelDisplay({ nativeModel: native, uiSettings: settings() })',
        'nora-model-group-head',
        'data-model-add',
        'openConfig',
    ]) {
        if (!modelSheet.includes(signal)) {
            throw new Error(`Model configuration must render saved model choices through the shared projection: ${signal}`);
        }
    }

    getNamedFunction(modelController, 'openConfig');
    for (const signal of ['data-model-provider', 'DeepSeek', 'OpenAI', 'OpenRouter', '全自定义']) {
        if (!modelController.includes(signal)) throw new Error(`Model setup must offer provider templates and a custom path: ${signal}`);
    }

    if (!/data-message-action="edit"[\s\S]*data-message-action="suggest"[\s\S]*data-message-action="regenerate"/.test(messageViewAdapter)) {
        throw new Error('Smart Reply must appear between Edit and Regenerate on the latest assistant message.');
    }

    if (!/await storyScroller\.toLatest\(\)/.test(noraUi + worldController + startupController)) {
        throw new Error('World activation must settle at the latest visible message.');
    }

    for (const signal of [
        '.nora-message-controls button {',
        'font-size: 9px;',
        '.nora-card-waterfall { display: grid;',
        'grid-template-columns: repeat(var(--nora-library-columns), 120px);',
        '.nora-card-library-item { position: relative; display: flex; width: 120px; height: 224px;',
        '.nora-card-library-open > span {',
        '.nora-card-library-open > span::before {',
        'grid-template-columns: repeat(var(--nora-library-mobile-columns), 104px);',
        'grid-template-rows: 180px minmax(0, 1fr);',
        '.nora-library-pager {',
    ]) {
        if (!noraCss.includes(signal)) throw new Error(`Nora UX sizing/layout contract is missing: ${signal}`);
    }

    if (noraCss.includes('.nora-card-library-item::after')) {
        throw new Error('Character library must not restore the detached faux pedestal treatment.');
    }

    for (const signal of ['#nora-new-world { border-radius: 999px;', 'border-radius: 50% !important;', '.nora-modal.nora-plain-sheet .nora-dialog-kicker { display: none;', '.nora-model-item.active', '.loreSummaryItem.is-triggered .loreTitle', 'article.is-triggered strong', '.loreTitle', '.nora-entry-summary', 'text-overflow: ellipsis;', '.nora-lore-detail', '.nora-card-waterfall', '.modelUnitHead']) {
        if (!noraCss.includes(signal)) throw new Error(`Nora visual contract is missing: ${signal}`);
    }

    if (!messageViewAdapter.includes("const lastMessage = [...messages].reverse().find(message => message.getAttribute('is_system') !== 'true');")) {
        throw new Error('Swipe and regenerate must target the actual final non-system message.');
    }

    if (!/const isLastAssistant = message === lastMessage && message\.getAttribute\('is_user'\) !== 'true';/.test(messageViewAdapter)) {
        throw new Error('Swipe and regenerate must be hidden while the final message belongs to the user.');
    }

    if (!/regenerate:\s*async\s*\(\{ signal \} = \{\}\)\s*=>\s*\{[\s\S]*ensureBackendReady\(\)/.test(messageAdapter)) {
        throw new Error('Regenerate must prepare the model backend before dispatch.');
    }

    for (const signal of ['ensureCustomBackendAuth(current)', 'settings.custom_url', 'settings.custom_model', '文本模型配置缺失']) {
        if (!modelAdapter.includes(signal)) {
            throw new Error(`Custom model dispatch must fail before ST generation when endpoint configuration is missing: ${signal}`);
        }
    }

    if (!/async function swipe\(id, direction\)/.test(messageAdapter)) {
        throw new Error('Swipe must expose an async result instead of silently returning.');
    }

    console.log(`nora-ui-shell-contract=PASS nodes=${requiredShellIds.length}`);
}

// nora-ui-modules-contract.mjs
{
    const { default: fs } = await import("node:fs");
    const { default: path } = await import("node:path");
    const { parse } = await import("acorn");

    const root = path.resolve(import.meta.dirname, '../../..');
    const uiRoot = path.join(root, 'native-extensions/nora-ui');
    const index = readContractFile(path.join(uiRoot, 'index.js'), 'utf8');
    const imports = parse(index, { ecmaVersion: 'latest', sourceType: 'module' }).body.filter(node => node.type === 'ImportDeclaration');
    const gatewaySource = readContractFile(path.join(uiRoot, 'card-action-gateway.js'), 'utf8');
    const messageControllerSource = readContractFile(path.join(uiRoot, 'message-controller.js'), 'utf8');
    const worldControllerSource = readContractFile(path.join(uiRoot, 'world-controller.js'), 'utf8');
    const singleQuote = String.fromCharCode(39);

    if (!/createRuntimePluginLibrary\(\{[^}]*selectAll: \$\$/s.test(index)) {
        throw new Error('Plugin library must receive the multi-element selector, not querySelector.');
    }

    if (!index.includes('function mount({ story })')
        || !index.includes('const { state, messages, cards, worldbook, model, mvu, settings: settingsDomain, transport, worlds, presets } = story || {};')) {
        throw new Error('Nora UI mount must consume the named story domain interfaces.');
    }
    if (/function mount\(\{\s*runtime|\bruntime:\s*story\.runtime|story\.runtime/.test(index)) {
        throw new Error('Nora UI entry must not recreate or accept the flat Runtime bridge.');
    }

    const controllerDomains = new Map([
        ['ui-store.js', ['state', 'settingsDomain']],
        ['story-action-dispatcher.js', ['messages']],
        ['card-action-gateway.js', ['storyActions']],
        ['message-controller.js', ['messages', 'model']],
        ['card-capability-controller.js', ['cards']],
        ['character-controller.js', ['cards']],
        ['worldbook-controller.js', ['worldbook']],
        ['model-controller.js', ['model', 'mvu', 'settingsDomain']],
        ['world-controller.js', ['settingsDomain']],
        ['panel-controller.js', ['settingsDomain']],
        ['startup-controller.js', ['state']],
    ]);

    for (const [file, domains] of controllerDomains) {
        const source = readContractFile(path.join(uiRoot, file), 'utf8');
        if (/\bruntime\./.test(source)) throw new Error(`${file} must not depend on the flat Runtime interface.`);
        for (const domain of domains) {
            if (!new RegExp(`\\b${domain}\\b`).test(source)) {
                throw new Error(`${file} must consume the ${domain} domain interface.`);
            }
        }
    }

    const modules = new Map([
        ['ui-store.js', 'createUiStore'],
        ['story-action-dispatcher.js', 'createStoryActionDispatcher'],
        ['card-action-gateway.js', 'createCardActionGateway'],
        ['ui-operation-registry.js', 'createUiOperationRegistry'],
        ['dialog-controller.js', 'createDialogController'],
        ['model-controller.js', 'createModelController'],
        ['character-controller.js', 'createCharacterController'],
        ['worldbook-controller.js', 'createWorldbookController'],
        ['smart-reply-controller.js', 'createSmartReplyController'],
        ['story-scroller.js', 'createStoryScroller'],
        ['st-message-view-adapter.js', 'createStMessageViewAdapter'],
        ['message-controller.js', 'createMessageController'],
        ['world-controller.js', 'createWorldController'],
        ['card-capability-controller.js', 'createCardCapabilityController'],
        ['world-creation-controller.js', 'createWorldCreationController'],
        ['panel-controller.js', 'createPanelController'],
        ['shell-controller.js', 'createShellController'],
        ['startup-controller.js', 'createStartupController'],
        ['reading-controller.js', 'createReadingController'],
    ]);

    const managementModules = new Set([
        'model-controller.js',
        'character-controller.js',
        'world-creation-controller.js',
        'reading-controller.js',
    ]);

    for (const [file, factory] of modules) {
        const source = readContractFile(path.join(uiRoot, file), 'utf8');
        if (!source.includes(`export function ${factory}`)) {
            throw new Error(`${file} must expose the ${factory} interface.`);
        }
        const staticImport = imports.some(node => node.source.value === `./${file}`
            && node.specifiers.some(specifier => specifier.imported?.name === factory));
        const dynamicImport = `import('./${file}')`;
        if (managementModules.has(file)) {
            if (!index.includes(dynamicImport) || staticImport) {
                throw new Error(`Nora UI management module must load on demand: ${file}`);
            }
        } else if (!staticImport) {
            throw new Error(`Nora UI entry must compose ${factory}.`);
        }
    }

    if (!index.includes('import(' + singleQuote + './mvu-model-adapter.js' + singleQuote + ')')) {
        throw new Error('MVU model management must load with the model sheet, not during startup.');
    }

    for (const removedDefinition of [
        'function openModal(',
        'function openModelConfigSheet(',
        'function openCharacterLibrary(',
        'function editWorldbookEntry(',
        'async function sendMessage(',
        'async function queueWorldSelection(',
        'function openNewWorldSheet(',
        'function renderPanel(',
        'async function hydrateUi(',
        'function createLayout(',
    ]) {
        if (index.includes(removedDefinition)) {
            throw new Error(`Nora UI entry still owns module implementation: ${removedDefinition}`);
        }
    }

    for (const signal of [
        'storyActions = createStoryActionDispatcher({',
        'cardActionGateway = createCardActionGateway({',
        'cardActionGateway.start();',
        "await storyActions.execute({ type: 'story.send', text });",
        "await storyActions.execute({ type: 'story.regenerate' });",
        "storyActions.execute({ type: 'story.edit-and-regenerate'",
        "storyActions.execute({ type: 'story.retry'",
        'operations.run(' + singleQuote + 'world' + singleQuote,
        'current.degraded = error;',
        'refreshWorldsAfterCommit(',
    ]) {
        if (!(index + messageControllerSource + worldControllerSource).includes(signal)) {
            throw new Error(`Nora UI must route generation through StoryActionDispatcher: ${signal}`);
        }
    }

    const smartReplyController = readContractFile(path.join(uiRoot, 'smart-reply-controller.js'), 'utf8');
    if (!smartReplyController.includes("await storyActions.execute({ type: 'sidecar.suggest-replies' });")) {
        throw new Error('Smart Reply must route model work through StoryActionDispatcher.');
    }

    for (const signal of [
        "const CARD_COMPLETION_REQUEST = 'request_chat_completion';",
        "storyActions.execute({ type: 'story.send', text, origin: 'card.post-message' })",
        'isEmbeddedSource(event.source)',
        'consumeLegacyInput(event)',
        "error.code = 'NORA_UNSUPPORTED_CARD_ACTION';",
    ]) {
        if (!gatewaySource.includes(signal)) throw new Error(`Card actions must cross the canonical Gateway: ${signal}`);
    }
    if (/send_but|send_textarea|mes_stop/.test(gatewaySource)) {
        throw new Error('CardActionGateway must not restore or simulate removed ST composer controls.');
    }

    for (const file of ['model-controller.js', 'character-controller.js', 'worldbook-controller.js']) {
        const source = readContractFile(path.join(uiRoot, file), 'utf8');
        if (!source.includes('operations.run(') || !source.includes('operations.isBusy(')) {
            throw new Error(`${file} must use UiOperationRegistry for non-model mutations.`);
        }
    }

    // A terminating newline ends the last authored line; it does not add a line.
    const lineCount = index.split('\n').length - Number(index.endsWith('\n'));
    // The accepted reading controls add 15 lines of lazy composition to the
    // previous 500-line entry. Keep a bounded entry and check that loading seam above.
    if (lineCount > 520) throw new Error(`Nora UI entry is still too broad: ${lineCount} lines.`);

    for (const file of fs.readdirSync(uiRoot).filter(name => name.endsWith('.js') && name !== 'st-message-view-adapter.js')) {
        const source = readContractFile(path.join(uiRoot, file), 'utf8');
        if (/(?:#chat\b|#sheld\b|\.mes_text\b|\.mes_block\b|#chat \.mes\b)/.test(source)) {
            throw new Error(`${file} must not know the ST message DOM contract.`);
        }
    }

    console.log(`nora-ui-modules-contract=PASS entry_lines=${lineCount} modules=${modules.size}`);
}

// nora-mobile-viewport-contract.mjs
{
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: path } = await import("node:path");
    const { fileURLToPath } = await import("node:url");

    const { createViewportController } = await import("../../../native-extensions/nora-ui/viewport-controller.js");

    const testsRoot = path.dirname(fileURLToPath(import.meta.url));
    const engineRoot = path.dirname(testsRoot);
    const uiRoot = path.resolve(engineRoot, '../../native-extensions/nora-ui');

    function eventTarget(properties = {}) {
        const listeners = new Map();
        return Object.assign({
            addEventListener(name, listener) {
                const group = listeners.get(name) || new Set();
                group.add(listener);
                listeners.set(name, group);
            },
            removeEventListener(name, listener) {
                listeners.get(name)?.delete(listener);
            },
            dispatch(name) {
                for (const listener of listeners.get(name) || []) listener({ type: name });
            },
            listenerCount(name) {
                return listeners.get(name)?.size || 0;
            },
        }, properties);
    }

    function fixture({ innerHeight = 800, visualHeight, offsetTop = 0, activeElement = null } = {}) {
        const values = new Map();
        const root = {
            style: {
                setProperty(name, value) { values.set(name, value); },
            },
        };
        const viewport = visualHeight === undefined ? undefined : eventTarget({ height: visualHeight, offsetTop });
        const windowRef = eventTarget({ innerHeight, visualViewport: viewport });
        const documentRef = eventTarget({ activeElement });
        const observed = [];
        let disconnected = false;
        class ResizeObserverFake {
            constructor(callback) { this.callback = callback; }
            observe(element) { observed.push(element); }
            disconnect() { disconnected = true; }
        }
        const controller = createViewportController({
            windowRef,
            documentRef,
            root,
            scheduleFrame: callback => callback(),
            ResizeObserverImpl: ResizeObserverFake,
        });
        return { controller, windowRef, documentRef, viewport, root, values, observed, disconnected: () => disconnected };
    }

    {
        const state = fixture({
            innerHeight: 800,
            visualHeight: 420,
            activeElement: { tagName: 'TEXTAREA', isContentEditable: false },
        });
        state.controller.mount();
        assert.equal(state.values.get('--nora-vh'), '420px', 'the composer must stay above an overlay keyboard');
        assert.equal(state.values.get('--nora-vv-top'), '0px');
        assert.deepEqual(state.observed, [state.root]);

        state.viewport.height = 360;
        state.viewport.offsetTop = 24;
        state.viewport.dispatch('resize');
        assert.equal(state.values.get('--nora-vh'), '360px');
        assert.equal(state.values.get('--nora-vv-top'), '24px', 'panned WebViews must align the shell with the visible viewport');

        state.controller.dispose();
        assert.equal(state.viewport.listenerCount('resize'), 0);
        assert.equal(state.viewport.listenerCount('scroll'), 0);
        assert.equal(state.documentRef.listenerCount('focusin'), 0);
        assert.equal(state.documentRef.listenerCount('focusout'), 0);
        assert.equal(state.disconnected(), true);
    }

    {
        const state = fixture({ innerHeight: 800, visualHeight: 120 });
        state.controller.mount();
        assert.equal(state.values.get('--nora-vh'), '800px', 'a transient embedded-WebView visual viewport must not collapse the shell without keyboard focus');
        assert.equal(state.values.get('--nora-vv-top'), '0px');

        state.documentRef.activeElement = { tagName: 'INPUT', type: 'text', isContentEditable: false };
        state.viewport.height = 360;
        state.viewport.offsetTop = 18;
        state.documentRef.dispatch('focusin');
        assert.equal(state.values.get('--nora-vh'), '360px', 'an editable focus may activate the keyboard viewport');
        assert.equal(state.values.get('--nora-vv-top'), '18px');

        state.documentRef.activeElement = null;
        state.documentRef.dispatch('focusout');
        assert.equal(state.values.get('--nora-vh'), '800px', 'closing the keyboard must restore the layout viewport');
        assert.equal(state.values.get('--nora-vv-top'), '0px');
    }

    {
        const state = fixture({ innerHeight: 800 });
        state.controller.mount();
        assert.equal(state.values.get('--nora-vh'), '800px', 'desktop and older WebViews must fall back to innerHeight');
        state.windowRef.innerHeight = 640;
        state.windowRef.dispatch('resize');
        assert.equal(state.values.get('--nora-vh'), '640px');
    }

    {
        const shell = readContractFile(path.join(uiRoot, 'shell-controller.js'), 'utf8');
        const style = readContractFile(path.join(uiRoot, 'style.css'), 'utf8');
        const earlyShell = readContractFile(path.join(engineRoot, 'public/index.html'), 'utf8');
        assert.match(shell, /createViewportController\(\)/);
        assert.match(shell, /viewport\.mount\(\)/);
        assert.match(style, /#nora-layout\s*\{[^}]*top:\s*var\(--nora-vv-top\);[^}]*height:\s*var\(--nora-vh\);/s);
        assert.match(earlyShell, /#nora-layout\s*\{[^}]*top:\s*var\(--nora-vv-top\);[^}]*height:\s*var\(--nora-vh\);/s);
        assert.ok(
            earlyShell.indexOf('const updateEarlyViewport') < earlyShell.indexOf('<style>'),
            'the deferred-runtime shell must own a reliable viewport height before first-paint CSS',
        );
        assert.match(earlyShell, /window\.__NORA_DISPOSE_EARLY_VIEWPORT__\s*=\s*disposeEarlyViewport/);
        assert.match(
            earlyShell,
            /body\.nora-product\s*>\s*\[name="templatesAndPopupsWrapper"\]\s*\{[^}]*display:\s*none\s*!important;/s,
            'legacy ST popup and editor hosts must never enter the mobile document flow when the keyboard pans the viewport',
        );
    }

    console.log('nora-mobile-viewport-contract=PASS');
}
