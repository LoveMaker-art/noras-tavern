// Static architecture contracts share immutable source reads within this process.
import fs from 'node:fs';
const contractText = new Map();
function readContractFile(file, options) {
    if (options !== 'utf8') return fs.readFileSync(file, options);
    const key = file instanceof URL ? file.href : String(file);
    if (!contractText.has(key)) contractText.set(key, fs.readFileSync(file, options));
    return contractText.get(key);
}

// nora-backend-surface-contract.mjs
{
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: path } = await import("node:path");
    const { fileURLToPath } = await import("node:url");

    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const source = relativePath => readContractFile(path.join(root, relativePath), 'utf8');
    const exists = relativePath => fs.existsSync(path.join(root, relativePath));

    const startup = source('src/server-startup.js');
    const extensions = source('public/scripts/extensions.js');
    const packageJson = JSON.parse(source('package.json'));
    const defaultConfig = source('default/config.yaml');

    for (const removedPath of [
        'src/endpoints/moving-ui.js',
        'src/endpoints/themes.js',
        'src/endpoints/data-maid.js',
        'src/endpoints/stable-diffusion.js',
        'src/endpoints/translate.js',
        'src/endpoints/classify.js',
        'src/endpoints/caption.js',
        'src/transformers.js',
        'public/scripts/extensions/stable-diffusion',
        'public/scripts/extensions/translate',
        'public/scripts/extensions/expressions',
        'public/scripts/extensions/caption',
    ]) {
        assert.equal(exists(removedPath), false, `${removedPath} must be removed from the Nora core runtime`);
    }

    for (const removedRoute of [
        '/api/moving-ui',
        '/api/themes',
        '/api/data-maid',
        '/api/sd',
        '/api/translate',
        '/api/extra/classify',
        '/api/extra/caption',
        '/savemovingui',
        '/savetheme',
    ]) {
        assert.doesNotMatch(startup, new RegExp(removedRoute.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    }

    assert.doesNotMatch(extensions, /['"](?:caption|expressions|stable-diffusion|translate)['"]/);
    assert.equal(packageJson.dependencies['sillytavern-transformers'], undefined);
    assert.equal(packageJson.dependencies['bing-translate-api'], undefined);
    assert.doesNotMatch(defaultConfig, /extensions:\s*[\s\S]*?\n\s+models:/);
    assert.doesNotMatch(defaultConfig, /^deepl:/m);

    for (const preservedRoute of [
        '/api/characters',
        '/api/chats',
        '/api/worldinfo',
        '/api/nora-worlds',
        '/api/nora-worlds-v2',
        '/api/nora-mvu-model',
        '/api/tokenizers',
        '/api/presets',
        '/api/secrets',
        '/api/extensions',
        '/api/search',
        '/api/backends/chat-completions',
        '/api/backends/text-completions',
        '/api/backups',
    ]) {
        assert.match(startup, new RegExp(preservedRoute.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `${preservedRoute} must remain registered`);
    }

    assert.doesNotMatch(startup, /\/api\/nora-imports/, 'the legacy import journal route must be removed');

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
        assert.match(startup, new RegExp(`\\b${providerRouter}\\b`), `${providerRouter} must remain registered`);
    }

    console.log('nora-backend-surface-contract=PASS');
}

// nora-core-only-contract.mjs
{
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: path } = await import("node:path");
    const { fileURLToPath } = await import("node:url");

    const engineRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const source = relative => readContractFile(path.join(engineRoot, relative), 'utf8');
    const exists = relative => fs.existsSync(path.join(engineRoot, relative));

    const startup = source('src/server-startup.js');
    const serverMain = source('src/server-main.js');
    const constants = source('src/constants.js');
    const workspace = source('src/workspace.js');
    const settingsRuntime = source('src/settings-runtime.js');
    const settingsEndpoint = source('src/endpoints/settings.js');
    const contentManager = source('src/endpoints/content-manager.js');
    const extensions = source('public/scripts/extensions.js');
    const packageJson = JSON.parse(source('package.json'));

    for (const removed of ['quick-replies', 'stats', 'vectors', 'speech']) {
        assert.doesNotMatch(startup, new RegExp(removed, 'i'), `${removed} route must be removed`);
        assert.equal(exists(`src/endpoints/${removed}.js`), false, `${removed} endpoint source must be removed`);
    }

    assert.doesNotMatch(serverMain, /statsInit|statsOnExit/);
    assert.doesNotMatch(constants, /quickreplies|vectors/i);
    assert.doesNotMatch(workspace, /quickreplies|vectors|stats\.json/i);
    assert.doesNotMatch(settingsRuntime, /quick-reply/i);
    assert.doesNotMatch(settingsEndpoint, /quickReplyPresets|quickreplies/i);
    assert.doesNotMatch(contentManager, /QUICK_REPLIES/);
    assert.doesNotMatch(extensions, /^\s*(tts|quickReply|speech_recognition|rvc|vectors):/m);

    for (const removedPath of [
        'src/vectors',
        'public/scripts/extensions/quick-reply',
        'public/scripts/extensions/tts',
        'public/scripts/extensions/vectors',
    ]) {
        assert.equal(exists(removedPath), false, `${removedPath} must be removed`);
    }

    assert.equal(packageJson.dependencies.vectra, undefined);
    assert.equal(packageJson.dependencies.wavefile, undefined);
    assert.equal(packageJson.overrides.vectra, undefined);

    console.log('nora-core-only-contract=PASS');
}

// nora-single-workspace-contract.mjs
{
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: path } = await import("node:path");
    const { fileURLToPath } = await import("node:url");

    const engineRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const source = relative => readContractFile(path.join(engineRoot, relative), 'utf8');
    const exists = relative => fs.existsSync(path.join(engineRoot, relative));

    const workspace = source('src/workspace.js');
    const serverMain = source('src/server-main.js');
    const startup = source('src/server-startup.js');
    const settings = source('src/endpoints/settings.js');
    const browserUser = source('public/scripts/workspace-user.js');
    const browserUserCompatibility = source('public/scripts/user.js');
    const packageJson = JSON.parse(source('package.json'));

    assert.match(workspace, /request\.user\s*=\s*getSingleUserContext\(\)/);
    assert.doesNotMatch(workspace, /ENABLE_ACCOUNTS|tryAutoLogin|requireAdminMiddleware|headerUserLogin|basicUserLogin/);
    assert.doesNotMatch(serverMain, /usersPublicRouter|loginPageMiddleware|shouldRedirectToLogin|requireLoginMiddleware/);
    assert.doesNotMatch(startup, /usersPrivateRouter|usersAdminRouter/);
    assert.doesNotMatch(settings, /getAllUserHandles|ENABLE_ACCOUNTS/);
    assert.match(settings, /enable_accounts:\s*false/);
    assert.doesNotMatch(browserUser, /\/api\/users\//);
    assert.match(browserUserCompatibility, /export\s*\{\s*isAdmin\s*\}\s*from\s*['"]\.\/workspace-user\.js['"]/);
    assert.doesNotMatch(browserUserCompatibility, /\/api\/users\/|login|password|account/i);

    for (const removed of [
        'src/endpoints/users-public.js',
        'src/endpoints/users-private.js',
        'src/endpoints/users-admin.js',
        'src/recover-password.js',
        'public/login.html',
        'public/scripts/login.js',
        'public/css/login.css',
        'public/scripts/templates/admin.html',
        'public/scripts/templates/userProfile.html',
        'public/css/accounts.css',
        'src/users.js',
    ]) {
        assert.equal(exists(removed), false, `${removed} must be removed from the single-workspace runtime`);
    }

    assert.equal(packageJson.dependencies.archiver, undefined);
    assert.equal(packageJson.devDependencies['@types/archiver'], undefined);

    for (const activeSource of [
        'src/server-main.js',
        'src/server-startup.js',
        'src/endpoints/settings.js',
        'src/endpoints/characters.js',
    ]) {
        assert.doesNotMatch(source(activeSource), /from ['"].*users\.js['"]/, `${activeSource} must use the workspace interface`);
    }

    console.log('nora-single-workspace-contract=PASS');
}

// nora-no-groups-contract.mjs
{
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: path } = await import("node:path");
    const { fileURLToPath } = await import("node:url");

    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

    function sourceFiles(directory) {
        if (!fs.existsSync(directory)) return [];
        return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
            const target = path.join(directory, entry.name);
            if (entry.isDirectory()) return sourceFiles(target);
            return /\.(?:js|mjs|html|css|json)$/.test(entry.name) ? [target] : [];
        });
    }

    for (const removedPath of [
        'public/css/character-group-overlay.css',
        'src/endpoints/groups.js',
    ]) {
        assert.equal(fs.existsSync(path.join(root, removedPath)), false, `${removedPath} must be removed`);
    }

    const files = [
        ...sourceFiles(path.join(root, 'public')),
        ...sourceFiles(path.join(root, 'src')),
        ...sourceFiles(path.join(root, 'default/content')),
        path.resolve(root, '../../native-extensions/nora-ui/index.js'),
    ].filter((file) => !file.endsWith('nora-no-groups-contract.mjs'));

    assert.equal(
        readContractFile(path.join(root, 'public/style.css'), 'utf8').includes('character-group-overlay.css'),
        false,
        'public/style.css must not load the removed Group overlay stylesheet',
    );

    const forbidden = [
        'groupsRouter',
        'migrateGroupChatsMetadataFormat',
        'createWorldGroup',
        'openWorldGroup',
        'deleteWorldGroup',
        'generateWorldGroupOnce',
        '/api/groups',
        'GROUP_CHAT_',
        'new_group_chat_prompt',
        'group_nudge_prompt',
        'groupNudge',
        'rm_group_chats_block',
        'newgroupchat_prompt',
    ];

    const compatibilityBoundary = readContractFile(path.join(root, 'public/scripts/group-chats.js'), 'utf8');
    assert.match(compatibilityBoundary, /export function getGroupNames\(\)/);
    assert.match(compatibilityBoundary, /return \[\];/);
    assert.equal(
        compatibilityBoundary.includes('/api/groups'),
        false,
        'the compatibility boundary must not restore Group persistence or HTTP behavior',
    );

    for (const file of files) {
        const source = readContractFile(file, 'utf8');
        for (const signal of forbidden) {
            assert.equal(source.includes(signal), false, `${path.relative(root, file)} must not reference ${signal}`);
        }
    }

    console.log(`nora-no-groups-contract=PASS files=${files.length}`);
}

// nora-brand-surface-contract.mjs
{
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: path } = await import("node:path");
    const { fileURLToPath } = await import("node:url");

    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const read = relativePath => readContractFile(path.join(root, relativePath), 'utf8');

    const html = read('public/index.html');
    const manifest = JSON.parse(read('public/manifest.json'));
    assert.equal(manifest.name, 'tavern');
    assert.equal(manifest.short_name, 'tavern');
    assert.ok(manifest.icons.every(icon => !/\bst(?:-launcher)?\.ico\b/i.test(icon.src)));
    const onboardingStart = html.indexOf('<div id="onboarding_template"');
    const onboardingEnd = html.indexOf('<div id="bogus_folder_template"', onboardingStart);
    assert.ok(onboardingStart >= 0 && onboardingEnd > onboardingStart, 'The first-run onboarding template must exist.');

    const onboarding = html.slice(onboardingStart, onboardingEnd);
    assert.match(onboarding, /欢迎来到 tavern/);
    assert.match(onboarding, /为你在故事中的角色取一个名字/);
    assert.doesNotMatch(onboarding, /SillyTavern|docs\.sillytavern|discord\.gg\/sillytavern/i);
    assert.doesNotMatch(html, /docs\.sillytavern|github\.com\/SillyTavern|discord\.gg\/sillytavern/i);

    const welcomePanel = read('public/scripts/templates/welcomePanel.html');
    assert.match(welcomePanel, /img\/logo\.png/);
    assert.match(welcomePanel, /alt="Nora"/);
    assert.doesNotMatch(welcomePanel, /SillyTavern|docs\.sillytavern|github\.com\/SillyTavern|discord\.gg\/sillytavern/i);

    for (const relativePath of [
        'public/scripts/nora-compat/st-kernel.js',
        'public/scripts/nora-adapters/st-runtime-adapter.js',
        'public/scripts/nora-adapters/st-world-adapter.js',
    ]) {
        const source = read(relativePath);
        assert.doesNotMatch(source, /SillyTavern (?:context|compatibility kernel) (?:is missing|did not expose)/);
        assert.match(source, /故事运行核心/);
    }

    const serverMain = read('src/server-main.js');
    assert.match(serverMain, /console\.log\(`Nora Tavern \$\{version\.pkgVersion\}`\)/);
    assert.match(serverMain, /setWindowTitle\('Nora Tavern WebServer'\)/);
    assert.match(serverMain, /Nora Tavern is listening on/);
    assert.doesNotMatch(serverMain, /SillyTavern (?:\$\{version\.pkgVersion\}|WebServer|is listening on)/);

    const serverStartup = read('src/server-startup.js');
    assert.match(serverStartup, /Another Nora Tavern instance may already be running/);
    assert.doesNotMatch(serverStartup, /Another SillyTavern instance may already be running/);

    assert.doesNotMatch(html, /#loader\.splash-screen/);
    for (const obsoleteIcon of ['public/st.ico', 'public/st-launcher.ico']) {
        assert.equal(fs.existsSync(path.join(root, obsoleteIcon)), false, `${obsoleteIcon} must be removed`);
    }

    const noraBundle = read('public/dist/nora/entry.js');
    assert.match(noraBundle, /故事运行核心/);
    assert.doesNotMatch(noraBundle, /SillyTavern (?:context|compatibility kernel) (?:is missing|did not expose)/);

    console.log('Nora visible-brand surface contract passed.');
}
