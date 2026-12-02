const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { readCard, writeCardArtifact, readPngCardData } = require('../core/card-io');
const { normalizeCard, summarizeCard } = require('../core/card-model');
const { parseCardMarkdown, cardToMarkdown } = require('../card-md/card-md');
const { createMvuPatch } = require('../mvu/mvu-compiler');
const { createStatusbarPatch } = require('../statusbar/statusbar');
const { applyPatchSet } = require('../core/patch-engine');
const { runQualityGate } = require('../quality/quality-gate');
const { compileWorld } = require('./world-authoring');
const { authoringTarget, projectTarget } = require('./target-contract');

const PROJECT_FORMAT = 'nora-card-project/v1';

function initProject(projectDir, options = {}) {
  const target = authoringTarget(options.target === undefined ? 'nt' : options.target);
  const root = prepareEmptyProjectDir(projectDir);
  const name = String(options.name || '未命名世界').trim();
  const slug = slugify(options.slug || name);
  ensureProjectDirs(root);
  const card = normalizeCard({ name, description: '', personality: '', scenario: '', first_mes: '', mes_example: '' });
  card.data.creator = options.creator || 'Nora';
  const config = createProjectConfig({ slug, sourceType: 'new', target });
  writeJson(path.join(root, 'card.project.json'), config);
  fs.writeFileSync(path.join(root, 'card.md'), cardToMarkdown(card, { worldCard: target === 'nt' }), 'utf8');
  return { ok: true, project: root, config, files: listProjectFiles(root) };
}

function ingestProject(inputPath, projectDir, options = {}) {
  const target = options.target === undefined ? undefined : authoringTarget(options.target);
  const root = prepareEmptyProjectDir(projectDir);
  const loaded = readCard(inputPath);
  const card = normalizeCard(loaded.card);
  const slug = slugify(options.slug || card.data.name || path.basename(inputPath, path.extname(inputPath)));
  ensureProjectDirs(root);
  const sourceExt = path.extname(inputPath).toLowerCase();
  const sourceRelative = `source/original${sourceExt}`;
  fs.copyFileSync(path.resolve(inputPath), path.join(root, sourceRelative));
  writeJson(path.join(root, 'source/passthrough.json'), card);
  fs.writeFileSync(path.join(root, 'card.md'), cardToMarkdown(card), 'utf8');

  const extracted = extractAdvancedFeatures(card);
  if (extracted.mvu) writeJson(path.join(root, 'source/extracted-mvu.json'), extracted.mvu);
  if (extracted.statusbar) fs.writeFileSync(path.join(root, 'source/extracted-statusbar.html'), extracted.statusbar, 'utf8');

  const config = createProjectConfig({
    slug,
    sourceType: 'imported',
    original: sourceRelative,
    passthrough: 'source/passthrough.json', target
  });
  writeJson(path.join(root, 'card.project.json'), config);
  return {
    ok: true,
    project: root,
    source: loaded.source,
    card: summarizeCard(card),
    extracted: { mvu: !!extracted.mvu, statusbar: !!extracted.statusbar },
    files: listProjectFiles(root)
  };
}

function buildProject(projectDir, options = {}) {
  const root = path.resolve(projectDir);
  // Keep previous artifacts, but never authorize their import after a failed build.
  writeJson(path.join(root, 'reports/build-manifest.json'), { format: 'nora-card-build/v1', quality: { passed: false }, reason: 'Build not yet validated' });
  const config = readProjectConfig(root);
  const target = projectTarget(config);
  const sources = sourceHashes(root);
  if (target === 'nt' && config.source?.type === 'new' && !config.world) throw new Error('New World cards require world.persona and world.characters');
  if (target === 'st' && config.world !== undefined) throw new Error('ST projects do not compile a Nora world; keep character content in ST fields');
  const cardMdPath = path.join(root, 'card.md');
  const baseCard = config.source?.passthrough
    ? JSON.parse(fs.readFileSync(resolveWithin(root, config.source.passthrough), 'utf8'))
    : null;
  let { card } = parseCardMarkdown(fs.readFileSync(cardMdPath, 'utf8'), { baseCard });
  if (target === 'st' && config.source?.type === 'new' && card.data.extensions?.nora_world) throw new Error('New ST cards cannot inherit Nora world metadata');
  if (target !== 'st') card = compileWorld(card, config.world);
  // Score authored content after World compilation, before generated technical entries.
  const writingCard = card;

  const mvuPath = featurePath(root, config.features?.mvu, 'features/mvu.json');
  let compiledMvuProtocol = null;
  if (mvuPath && fs.existsSync(mvuPath)) {
    const expected = target === 'st' ? 'legacy' : 'nora-mvu/1';
    if (target === 'st' && config.mvu?.protocol !== undefined && config.mvu.protocol !== 'legacy') throw new Error('ST MVU cards require legacy');
    if (config.source?.type === 'new' && config.mvu?.protocol !== undefined && config.mvu.protocol !== expected) throw new Error(`New ${target.toUpperCase()} MVU cards require ${expected}`);
    compiledMvuProtocol = config.mvu?.protocol ?? (config.source?.type === 'new' ? expected : 'legacy');
    const patch = createMvuPatch(card, JSON.parse(fs.readFileSync(mvuPath, 'utf8')), {
      ...config.mvu,
      protocol: compiledMvuProtocol,
    });
    card = applyPatchSet(card, patch).card;
  }
  const statusbarPath = featurePath(root, config.features?.statusbar, 'features/statusbar.html');
  let statusbarHtml = '';
  if (statusbarPath && fs.existsSync(statusbarPath)) {
    statusbarHtml = fs.readFileSync(statusbarPath, 'utf8');
    const patch = createStatusbarPatch(statusbarHtml, { mode: config.statusbar?.mode || 'mvu', contract: card.data.extensions?.cfMvuFieldContract });
    card = applyPatchSet(card, patch).card;
  }

  const profile = options.profile || config.build?.profile || 'release';
  const quality = runQualityGate({ card, writingCard, cardMdPath, statusbarHtml, profile, target, scoreWriting: options.scoreWriting === true });
  ensureDir(path.join(root, 'reports'));
  writeJson(path.join(root, 'reports/quality.json'), quality);
  if (!quality.passed) {
    const error = new Error(`Build blocked by quality gate: ${quality.hardFailures.join(', ')}`);
    error.code = 'QUALITY_GATE_FAILED';
    error.report = quality;
    throw error;
  }

  const buildDir = path.join(root, 'build');
  ensureDir(buildDir);
  const slug = config.slug;
  const jsonPath = path.join(buildDir, `${slug}.v2.json`);
  const pngPath = path.join(buildDir, `${slug}.png`);
  writeCardArtifact({ card, outputPath: jsonPath });

  const coverPath = selectCover(root, config);
  let png = null;
  if (coverPath) {
    writeCardArtifact({ card, outputPath: pngPath, coverPath });
    const roundTrip = readCard(pngPath);
    const embedded = readPngCardData(fs.readFileSync(pngPath));
    if (!embedded.availableKeywords.includes('chara') || !embedded.availableKeywords.includes('ccv3')) {
      throw new Error('Built PNG is missing chara/ccv3 dual metadata');
    }
    if (roundTrip.card.data.name !== card.data.name) throw new Error('Built PNG round-trip changed the card name');
    png = relative(root, pngPath);
  }

  const artifacts = { v2Json: relative(root, jsonPath), v3Png: png };
  const manifest = {
    format: 'nora-card-build/v1',
    projectFormat: PROJECT_FORMAT,
    target,
    dependencies: [
      ...(statusbarHtml || mvuPath ? [{ id: 'tavern-helper', required: true, reason: 'script execution and message APIs' }] : []),
      ...(mvuPath ? [{ id: 'mvu', protocol: compiledMvuProtocol, required: true,
        baseline: 'MagVarUpdate@7fe9ae7cfe01f13d606f7a2e533a458431fe318c', runtimeVerified: false }] : []),
    ],
    sources,
    slug,
    card: summarizeCard(card),
    quality: { passed: quality.passed, profile, writingScore: quality.writing?.score ?? null },
    artifacts,
    sha256: Object.fromEntries(Object.entries(artifacts).filter(([, value]) => value)
      .map(([key, value]) => [key, sha256(fs.readFileSync(path.join(root, value)))]))
  };
  if (JSON.stringify(sources) !== JSON.stringify(sourceHashes(root))) throw new Error('Project sources changed during build; rebuild before delivery');
  writeJson(path.join(root, 'reports/build-manifest.json'), manifest);
  return { ok: true, project: root, manifest, quality };
}

function inspectProject(projectDir) {
  const root = path.resolve(projectDir);
  const config = readProjectConfig(root);
  const target = projectTarget(config);
  const baseCard = config.source?.passthrough
    ? JSON.parse(fs.readFileSync(resolveWithin(root, config.source.passthrough), 'utf8'))
    : null;
  const parsed = parseCardMarkdown(fs.readFileSync(path.join(root, 'card.md'), 'utf8'), { baseCard });
  if (target === 'st' && config.world !== undefined) throw new Error('ST projects do not compile a Nora world');
  const card = target === 'st' ? parsed.card : compileWorld(parsed.card, config.world);
  return { ok: true, project: root, target, config, card: summarizeCard(card), files: listProjectFiles(root) };
}

function createProjectConfig({ slug, sourceType, original = null, passthrough = null, target }) {
  return {
    format: PROJECT_FORMAT,
    slug,
    ...(target === undefined ? {} : { target }),
    source: { type: sourceType, original, passthrough },
    build: { profile: 'release', target: 'v2-json+v3-png', cover: 'assets/cover.png' },
    features: { mvu: null, statusbar: null },
    ...(sourceType === 'new' && target !== 'st' ? { world: { persona: { name: '', description: '' }, characters: [] } } : {}),
    mvu: { keepFloors: 3 },
    statusbar: { mode: 'mvu' }
  };
}

function readProjectConfig(root) {
  const configPath = path.join(root, 'card.project.json');
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  if (config.format !== PROJECT_FORMAT) throw new Error(`Unsupported project format: ${config.format || 'missing'}`);
  if (!config.slug || slugify(config.slug) !== config.slug) throw new Error('Project slug must be lowercase ASCII letters, digits, and hyphens');
  projectTarget(config);
  return config;
}

function extractAdvancedFeatures(card) {
  const groups = card.data.extensions?.cfMvuVarGroups;
  const mvu = Array.isArray(groups) && groups.length
    ? { variables: groups.flatMap(group => (group.fields || []).map(field => ({
      group: group.name,
      field: field.name,
      type: field.type,
      default: field.defaultValue,
      min: field.min,
      max: field.max,
      clamp: field.clamp,
      enumValues: field.enumValues,
      description: field.description
    }))) }
    : null;
  const statusScript = card.data.extensions?.regex_scripts?.find(script => ['状态栏美化', '状态栏'].includes(script.scriptName));
  return { mvu, statusbar: statusScript ? extractHtmlFence(statusScript.replaceString) : '' };
}

function extractHtmlFence(value) {
  const text = String(value || '');
  const match = text.match(/```html\s*([\s\S]*?)\s*```/i);
  return match ? match[1].trim() : '';
}

function featurePath(root, configured, fallback) {
  if (configured === false) return null;
  if (typeof configured === 'string') return requiredFeature(root, configured);
  if (configured && typeof configured === 'object' && configured.enabled === false) return null;
  if (configured && typeof configured === 'object' && configured.path) return requiredFeature(root, configured.path);
  const candidate = resolveWithin(root, fallback);
  return fs.existsSync(candidate) ? candidate : null;
}

function requiredFeature(root, relative) {
  const file = resolveWithin(root, relative);
  if (!fs.existsSync(file)) throw Object.assign(new Error(`Declared feature file is missing: ${relative}`), { code: 'FEATURE_FILE_MISSING' });
  return file;
}

function sourceHashes(root) {
  const hashes = {};
  const walk = (dir, prefix = '') => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!prefix && ['build', 'reports'].includes(entry.name)) continue;
      const rel = prefix + entry.name;
      if (entry.isSymbolicLink()) throw new Error(`Project source symlink is not supported: ${rel}`);
      if (entry.isDirectory()) walk(path.join(dir, entry.name), rel + '/');
      else if (entry.isFile()) hashes[rel] = sha256(fs.readFileSync(path.join(dir, entry.name)));
    }
  };
  walk(root);
  return hashes;
}

function selectCover(root, config) {
  const configured = config.build?.cover ? resolveWithin(root, config.build.cover) : null;
  if (configured && fs.existsSync(configured)) return configured;
  if (config.source?.original && path.extname(config.source.original).toLowerCase() === '.png') {
    const original = resolveWithin(root, config.source.original);
    if (fs.existsSync(original)) return original;
  }
  return null;
}

function prepareEmptyProjectDir(projectDir) {
  const root = path.resolve(projectDir);
  if (fs.existsSync(root) && fs.readdirSync(root).length) throw new Error(`Project directory is not empty: ${root}`);
  ensureDir(root);
  return root;
}

function ensureProjectDirs(root) {
  ['assets', 'build', 'features', 'reports', 'source'].forEach(dir => ensureDir(path.join(root, dir)));
}

function listProjectFiles(root) {
  const files = [];
  const walk = dir => {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) walk(full);
      else files.push(relative(root, full));
    }
  };
  walk(root);
  return files.sort();
}

function resolveWithin(root, relativePath) {
  const resolved = path.resolve(root, relativePath);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) throw new Error(`Project path escapes root: ${relativePath}`);
  return resolved;
}

function writeJson(filePath, value) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

function ensureDir(dir) { fs.mkdirSync(dir, { recursive: true }); }
function relative(root, file) { return path.relative(root, file).split(path.sep).join('/'); }
function sha256(buffer) { return crypto.createHash('sha256').update(buffer).digest('hex'); }
function slugify(value) {
  const slug = String(value || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return slug || `card-${sha256(Buffer.from(String(value || 'card'))).slice(0, 8)}`;
}

module.exports = {
  PROJECT_FORMAT,
  initProject,
  ingestProject,
  buildProject,
  inspectProject,
  readProjectConfig,
  extractAdvancedFeatures,
  sourceHashes,
  slugify
};
