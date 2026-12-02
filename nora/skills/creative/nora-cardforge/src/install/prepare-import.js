const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { readCard } = require('../core/card-io');
const { summarizeCard, normalizeCard } = require('../core/card-model');
const { sourceHashes, readProjectConfig } = require('../project/project-engine');
const { projectTarget } = require('../project/target-contract');

const MAX_BYTES = 64 * 1024 * 1024;
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function dataHash(value) {
  const sorted = item => Array.isArray(item) ? item.map(sorted)
    : item && typeof item === 'object' ? Object.fromEntries(Object.keys(item).sort().map(key => [key, sorted(item[key])])) : item;
  return sha256(JSON.stringify(sorted(value ?? null)));
}

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function projectFile(root, relative) {
  if (typeof relative !== 'string' || path.isAbsolute(relative)) fail('IMPORT_PATH_INVALID', 'Expected a project-relative artifact path');
  const file = path.resolve(root, relative);
  const rel = path.relative(root, file);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`)) fail('IMPORT_PATH_INVALID', 'Artifact escapes project root');
  // Reject symlink components, including in-root aliases, before reading bytes.
  let current = root;
  for (const part of rel.split(path.sep)) {
    current = path.join(current, part);
    if (fs.lstatSync(current).isSymbolicLink()) fail('IMPORT_PATH_INVALID', 'Project artifacts must not use symlinks');
  }
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > MAX_BYTES) fail('IMPORT_FILE_INVALID', 'Expected a regular artifact of at most 64 MiB');
  return file;
}

function prepareImport(projectDir, { uploadRoot, idempotencyKey, dryRun = false } = {}) {
  const root = fs.realpathSync(projectDir);
  const target = projectTarget(readProjectConfig(root));
  if ((target !== 'st' || idempotencyKey !== undefined) && (typeof idempotencyKey !== 'string' || !idempotencyKey.trim() || idempotencyKey !== idempotencyKey.trim() || idempotencyKey.length > 200)) {
    fail('IMPORT_KEY_REQUIRED', 'Provide one stable idempotency key (1–200 characters) per intended new World; reuse it on retries');
  }
  if (typeof uploadRoot !== 'string' || !path.isAbsolute(uploadRoot)) fail('IMPORT_ROOT_REQUIRED', 'Provide the actual absolute upload directory for the selected product');
  const uploads = fs.realpathSync(uploadRoot);
  if (!fs.statSync(uploads).isDirectory() || uploads === path.parse(uploads).root) fail('IMPORT_ROOT_INVALID', 'Expected a dedicated existing upload directory');
  const manifest = JSON.parse(fs.readFileSync(projectFile(root, 'reports/build-manifest.json'), 'utf8'));
  if (manifest.format !== 'nora-card-build/v1' || manifest.quality?.passed !== true) fail('IMPORT_BUILD_INVALID', 'Build the project successfully before preparing import');
  if (manifest.target !== undefined && manifest.target !== target) fail('IMPORT_TARGET_CHANGED', 'Manifest target differs from the project target; rebuild before importing');
  if (!manifest.sources || JSON.stringify(manifest.sources) !== JSON.stringify(sourceHashes(root))) fail('IMPORT_SOURCES_CHANGED', 'Project sources differ from the reviewed build; rebuild before importing');
  const kind = manifest.artifacts?.v3Png ? 'v3Png' : 'v2Json';
  const artifact = projectFile(root, manifest.artifacts?.[kind]);
  const extension = kind === 'v3Png' ? '.png' : '.json';
  if (path.extname(artifact).toLowerCase() !== extension) fail('IMPORT_FILE_INVALID', 'Artifact extension does not match its manifest type');
  const bytes = fs.readFileSync(artifact);
  const hash = sha256(bytes);
  if (hash !== manifest.sha256?.[kind]) fail('IMPORT_ARTIFACT_CHANGED', 'Artifact no longer matches its build hash; rebuild before importing');
  const loaded = readCard(artifact);
  const authoredWorld = loaded.card.data.extensions?.nora_world;
  if (target === 'st' && authoredWorld) fail('IMPORT_TARGET_INVALID', 'A Nora World artifact is not an authored ST card');
  const story = ['nora-world-card/1', 'nora-world-card/2'].includes(authoredWorld?.format) ? authoredWorld.story_context : null;
  const persona = story?.player?.profile?.identity;
  // World Core normalizes free/blank player identities on import. Compare the
  // stored representation without rewriting the authored artifact or request.
  const storedPersona = persona ? { name: String(persona.name || '').trim() || '玩家',
    description: String(persona.description || '').trim() } : undefined;
  if (loaded.card.data.name !== manifest.card?.name) fail('IMPORT_CARD_MISMATCH', 'Artifact name does not match its build manifest');
  if (kind === 'v3Png' && (loaded.source.chunkKeyword !== 'ccv3' || !['chara', 'ccv3'].every(key => loaded.source.availableKeywords.includes(key)))) {
    fail('IMPORT_FILE_INVALID', 'Expected a dual-metadata V2/V3 PNG');
  }
  // No card rewrite here: imported scripts and unknown fields keep identical bytes.
  const destination = path.join(uploads, `cardforge-${hash}${extension}`);
  let reused = false;
  const verifyExisting = () => {
    const stat = fs.lstatSync(destination);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== bytes.length || sha256(fs.readFileSync(destination)) !== hash) {
      fail('IMPORT_STAGING_CONFLICT', 'Existing staged file is not the expected artifact; it was not overwritten');
    }
    return true;
  };
  try { reused = verifyExisting(); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!dryRun && !reused) {
    const temporary = path.join(uploads, `.cardforge-${crypto.randomUUID()}.tmp`);
    try {
      fs.writeFileSync(temporary, bytes, { flag: 'wx', mode: 0o600 });
      try { fs.linkSync(temporary, destination); }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        reused = verifyExisting();
      }
    } finally {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    }
  }
  if (target === 'st') return {
    ok: true, target, stage: dryRun ? 'preview' : 'prepared', dryRun, reused,
    artifact, artifactSha256: hash, bytes: bytes.length, card: summarizeCard(loaded.card),
    stagedPath: destination, worldChanged: false, runtimeVerified: false,
    effect: 'Deliver to the selected SillyTavern character import; no Nora World or default-product change.',
    delivery: { product: 'sillytavern', action: 'character-import', filePath: destination,
      sha256: hash, ready: !dryRun, backendIdempotency: 'not-provided' },
    expected: { name: loaded.card.data.name, stCardSha256: dataHash(stVerificationView(loaded.card)) },
  };
  return {
    ok: true, stage: dryRun ? 'preview' : 'prepared', dryRun, reused,
    artifact, artifactSha256: hash, bytes: bytes.length, card: summarizeCard(loaded.card),
    stagedPath: destination, worldChanged: false, runtimeVerified: false,
    effect: 'The MCP call creates a NEW World; it is not library-only storage or an existing-World replacement.',
    mcpCall: {
      tool: 'nora.world.import',
      arguments: { filePath: destination, idempotencyKey, ...(persona ? { personaName: persona.name, personaDescription: persona.description } : {}) },
      requiresConfirmation: true,
      ready: !dryRun,
    },
    recovery: { tool: 'nora.operation.get', operationId: `operation:${sha256(idempotencyKey).slice(0, 32)}` },
    expected: { sourceSha256: hash, name: loaded.card.data.name,
      ...(authoredWorld?.format === 'nora-world-card/2' ? { cardFormat: authoredWorld.format } : {}),
      ...(story ? { personaSha256: dataHash(storedPersona), charactersSha256: dataHash(story.characters),
        characterIds: story.characters.map(actor => actor.id) } : {}) },
  };
}

function verifyImport(prepared, inspection) {
  if (prepared?.target === 'st') {
    if (prepared.stage !== 'prepared' || !prepared.expected?.stCardSha256 || !inspection) fail('IMPORT_VERIFICATION_INVALID', 'Expected staged ST handoff and fresh character-card readback');
    let view;
    try { view = stVerificationView(inspection.card || inspection); }
    catch { fail('IMPORT_VERIFICATION_INVALID', 'Read back the actual ST character data'); }
    const checks = { name: view.name === prepared.expected.name,
      authoredContent: dataHash(view) === prepared.expected.stCardSha256 };
    return { ok: Object.values(checks).every(Boolean), target: 'st', checks,
      mismatches: Object.keys(checks).filter(key => !checks[key]), evidence: 'st-character-content-readback', runtimeVerified: false };
  }
  const world = inspection?.world;
  if (prepared?.stage !== 'prepared' || !prepared.expected || !world?.world_id) fail('IMPORT_VERIFICATION_INVALID', 'Expected the staged handoff and fresh nora.world.inspect result');
  const expected = prepared.expected;
  const checks = {
    operation: world.source?.import_operation_id === prepared.recovery?.operationId,
    source: world.source?.sha256 === prepared.artifactSha256 && expected.sourceSha256 === prepared.artifactSha256,
    name: world.name === expected.name,
    ready: world.lifecycle?.status === 'READY',
    ...(expected.cardFormat ? { cardFormat: world.story_context?.card_format === expected.cardFormat } : {}),
    ...(expected.personaSha256 ? { persona: dataHash(world.persona) === expected.personaSha256,
      player: dataHash(world.story_context?.player?.profile?.identity) === expected.personaSha256,
      characters: dataHash(world.story_context?.characters) === expected.charactersSha256 } : {}),
  };
  return { ok: Object.values(checks).every(Boolean), worldId: world.world_id, checks,
    mismatches: Object.entries(checks).filter(([, passed]) => !passed).map(([name]) => name),
    evidence: 'stored-world-readback', runtimeVerified: false };
}

function stVerificationView(card) {
  const data = normalizeCard(card).data;
  const extensions = { ...data.extensions };
  // ST owns these UI/binding values; they are not authored character content.
  for (const key of ['fav', 'world', 'talkativeness']) delete extensions[key];
  return Object.fromEntries([...['name', 'description', 'personality', 'scenario', 'first_mes', 'mes_example',
    'creator_notes', 'system_prompt', 'post_history_instructions', 'alternate_greetings', 'tags', 'creator',
    'character_version', 'character_book'].map(key => [key, data[key]]), ['extensions', extensions]]);
}

module.exports = { prepareImport, verifyImport };
