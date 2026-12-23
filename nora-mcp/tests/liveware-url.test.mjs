import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

import { resolveVerifiedLivewareUrl, normalizeVerifiedLivewareUrl } from "../dist/st/liveware-url.js";
import { NoraControlPlane } from "../dist/nora-control-plane.js";
import { VanillaStControlPlane } from "../dist/st/vanilla-control-plane.js";

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "latin1");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function buildMinimalPngCard(cardObject) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(2, 0);
  ihdr.writeUInt32BE(2, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc(2 * (1 + 6), 0);
  const idat = zlib.deflateSync(raw);
  const b64 = Buffer.from(JSON.stringify(cardObject), "utf8").toString("base64");
  const textData = Buffer.concat([Buffer.from("chara", "latin1"), Buffer.from([0]), Buffer.from(b64, "latin1")]);
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("tEXt", textData),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

test("normalizeVerifiedLivewareUrl enforces strict *.apps.clawling.* HTTPS allowlist and strips query/credentials", () => {
  assert.equal(
    normalizeVerifiedLivewareUrl("https://st-abc123.apps.clawling.io"),
    "https://st-abc123.apps.clawling.io/",
  );
  assert.equal(
    normalizeVerifiedLivewareUrl("https://user:secret@My-App-1.apps.clawling.io/?token=xyz#section"),
    "https://my-app-1.apps.clawling.io/",
  );
  assert.equal(
    normalizeVerifiedLivewareUrl("https://my-app.apps.clawling.cn/sub?foo=bar"),
    "https://my-app.apps.clawling.cn/sub/",
  );

  for (const bad of [
    "",
    null,
    undefined,
    123,
    "http://st-abc.apps.clawling.io/",
    "https://evil.example.com/",
    "https://apps.clawling.io/",
    "https://st-abc.apps.clawling.io:8443/",
    "https://st-abc.apps.clawling.io@evil.com/",
    "https://evil.com/st-abc.apps.clawling.io/",
    "https://st_bad.apps.clawling.io/",
    "https://st-abc.apps.clawling../",
    "javascript:alert(1)",
  ]) {
    assert.equal(normalizeVerifiedLivewareUrl(bad), null, `Expected null for ${String(bad)}`);
  }
});

test("resolveVerifiedLivewareUrl prefers liveware-entry-notice.json, falls back to apps.json, checks candidate dirs, and rejects symlinks", async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "nora-liveware-url-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const stateRoot = path.join(root, "state");
  const hermesHome = path.join(root, "hermes");
  const hermesState = path.join(hermesHome, "tavern-state");
  const userDataRoot = path.join(root, "derived-state", "vanilla-st", "default-user");
  await fs.mkdir(stateRoot, { recursive: true });
  await fs.mkdir(hermesState, { recursive: true });
  await fs.mkdir(userDataRoot, { recursive: true });

  // 1. Missing files -> null (never throws)
  assert.equal(await resolveVerifiedLivewareUrl({ stateRoot, hermesHome, userDataRoot }), null);
  assert.equal(await resolveVerifiedLivewareUrl({}), null);

  // 2. Falls back to derived userDataRoot parent/parent apps.json with vanilla.domain
  const derivedState = path.dirname(path.dirname(userDataRoot));
  await fs.writeFile(
    path.join(derivedState, "apps.json"),
    JSON.stringify({ _mode: "vanilla-st", vanilla: { domain: "derived-st.apps.clawling.io" } }),
  );
  assert.equal(
    await resolveVerifiedLivewareUrl({ stateRoot, hermesHome, userDataRoot }),
    "https://derived-st.apps.clawling.io/",
  );

  // 3. hermesHome/tavern-state overrides lower-priority userDataRoot fallback; works when vanilla.domain is present even without _mode
  await fs.writeFile(
    path.join(hermesState, "apps.json"),
    JSON.stringify({ vanilla: { domain: "hermes-st.apps.clawling.io" } }),
  );
  assert.equal(
    await resolveVerifiedLivewareUrl({ stateRoot, hermesHome, userDataRoot }),
    "https://hermes-st.apps.clawling.io/",
  );

  // 4. Legacy apps.json without _mode === "vanilla-st" or vanilla.domain is ignored
  await fs.writeFile(
    path.join(stateRoot, "apps.json"),
    JSON.stringify({ console: { domain: "legacy-console.apps.clawling.io" } }),
  );
  assert.equal(
    await resolveVerifiedLivewareUrl({ stateRoot }),
    null,
  );

  // 5. stateRoot apps.json with _mode === "vanilla-st" overrides hermesHome
  await fs.writeFile(
    path.join(stateRoot, "apps.json"),
    JSON.stringify({ _mode: "vanilla-st", vanilla: { domain: "state-apps.apps.clawling.io" } }),
  );
  assert.equal(
    await resolveVerifiedLivewareUrl({ stateRoot, hermesHome, userDataRoot }),
    "https://state-apps.apps.clawling.io/",
  );

  // 6. liveware-entry-notice.json takes precedence over apps.json in the same dir and strips query/credentials
  await fs.writeFile(
    path.join(stateRoot, "liveware-entry-notice.json"),
    JSON.stringify({ url: "https://user:pass@notice-st.apps.clawling.io?lang=zh#top", sent: true }),
  );
  assert.equal(
    await resolveVerifiedLivewareUrl({ stateRoot, hermesHome, userDataRoot }),
    "https://notice-st.apps.clawling.io/",
  );

  // 7. Invalid domain in liveware-entry-notice.json falls back cleanly to apps.json
  await fs.writeFile(
    path.join(stateRoot, "liveware-entry-notice.json"),
    JSON.stringify({ url: "https://evil.example.com/" }),
  );
  assert.equal(
    await resolveVerifiedLivewareUrl({ stateRoot }),
    "https://state-apps.apps.clawling.io/",
  );

  // 8. Symlink rejection: symlinked notice is rejected (falls back to real apps.json); symlinked apps.json is also rejected -> null
  const externalNotice = path.join(root, "outside-notice.json");
  const externalApps = path.join(root, "outside-apps.json");
  await fs.writeFile(externalNotice, JSON.stringify({ url: "https://symlink-notice.apps.clawling.io/" }));
  await fs.writeFile(externalApps, JSON.stringify({ _mode: "vanilla-st", vanilla: { domain: "symlink-apps.apps.clawling.io" } }));
  await fs.unlink(path.join(stateRoot, "liveware-entry-notice.json"));
  await fs.symlink(externalNotice, path.join(stateRoot, "liveware-entry-notice.json"));
  assert.equal(
    await resolveVerifiedLivewareUrl({ stateRoot }),
    "https://state-apps.apps.clawling.io/",
  );
  await fs.unlink(path.join(stateRoot, "apps.json"));
  await fs.symlink(externalApps, path.join(stateRoot, "apps.json"));
  assert.equal(
    await resolveVerifiedLivewareUrl({ stateRoot }),
    null,
  );
});

test("NoraControlPlane.status exposes verified livewareUrl or null without affecting local ok", async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "nora-status-liveware-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const stRoot = path.join(root, "st");
  const stateRoot = path.join(root, "tavern-state");
  const userDataRoot = path.join(stateRoot, "vanilla-st", "default-user");
  const configPath = path.join(stateRoot, "config.yaml");
  await fs.mkdir(stRoot, { recursive: true });
  await fs.mkdir(userDataRoot, { recursive: true });
  await fs.writeFile(configPath, "dataRoot: ./data\n");

  const config = {
    mcpRoot: root,
    projectRoot: root,
    stRoot,
    stateRoot,
    nativeDataRoot: path.join(stateRoot, "vanilla-st"),
    userDataRoot,
    configPath,
    baseUrl: "http://127.0.0.1:8000",
    timeoutMs: 5000,
    modelTimeoutMs: 5000,
    gitTimeoutMs: 5000,
    mode: "operator",
    runtimeMode: "vanilla-st",
    uploadRoot: path.join(stateRoot, "imports"),
    inboundMediaRoots: [],
    hermesHome: root,
    logDirs: [],
  };
  const fakeHttp = { csrf: async () => "token" };
  const plane = new NoraControlPlane(config, fakeHttp);

  const withoutLiveware = await plane.status(undefined, async () => ({ pkgVersion: "1.19.1" }));
  assert.equal(withoutLiveware.ok, true);
  assert.equal(withoutLiveware.livewareUrl, null);

  await fs.writeFile(
    path.join(stateRoot, "liveware-entry-notice.json"),
    JSON.stringify({ url: "https://tavern-live.apps.clawling.io/" }),
  );
  const withLiveware = await plane.status(undefined, async () => ({ pkgVersion: "1.19.1" }));
  assert.equal(withLiveware.ok, true);
  assert.equal(withLiveware.livewareUrl, "https://tavern-live.apps.clawling.io/");
});

test("VanillaStControlPlane.importCharacter and createAuthoredCard include livewareUrl (verified URL or null)", async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "nora-card-liveware-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const stateRoot = path.join(root, "tavern-state");
  const userDataRoot = path.join(stateRoot, "vanilla-st", "default-user");
  const uploadRoot = path.join(stateRoot, "imports");
  await fs.mkdir(path.join(userDataRoot, "characters"), { recursive: true });
  await fs.mkdir(uploadRoot, { recursive: true });

  const storedCharacters = new Map();
  const fakeHttp = {
    async post(route, body) {
      if (route === "/api/characters/import") {
        const avatarFile = body.get("avatar");
        const baseName = path.parse(avatarFile?.name || "Hero.png").name;
        const avatar = `${baseName}.png`;
        storedCharacters.set(avatar, {
          avatar,
          name: baseName,
          description: "A test hero",
          first_mes: "Hello there!",
          data: {
            name: baseName,
            description: "A test hero",
            first_mes: "Hello there!",
            extensions: {},
          },
        });
        return { file_name: baseName };
      }
      if (route === "/api/characters/all") {
        return [...storedCharacters.values()];
      }
      if (route === "/api/characters/get") {
        const found = storedCharacters.get(body.avatar_url);
        if (!found) throw new Error("not found");
        return found;
      }
      if (route === "/api/worldinfo/list") return [];
      if (route === "/api/settings/get") return { settings: JSON.stringify({}) };
      return {};
    },
    async get() { return {}; },
    async download() { return Buffer.alloc(0); },
  };

  const config = {
    mcpRoot: root,
    projectRoot: root,
    stRoot: path.join(root, "st"),
    stateRoot,
    nativeDataRoot: path.join(stateRoot, "vanilla-st"),
    userDataRoot,
    configPath: path.join(stateRoot, "config.yaml"),
    baseUrl: "http://127.0.0.1:8000",
    timeoutMs: 5000,
    modelTimeoutMs: 5000,
    gitTimeoutMs: 5000,
    mode: "operator",
    runtimeMode: "vanilla-st",
    uploadRoot,
    inboundMediaRoots: [],
    hermesHome: root,
    logDirs: [],
  };

  const vanilla = new VanillaStControlPlane(config, fakeHttp);
  const cardPath = path.join(uploadRoot, "Alice.png");
  await fs.writeFile(cardPath, buildMinimalPngCard({
    spec: "chara_card_v2",
    spec_version: "2.0",
    data: { name: "Alice", description: "Story host", first_mes: "Welcome in." },
  }));

  // 1. Local direct install (no liveware files) -> livewareUrl: null
  const importedLocal = await vanilla.importCharacter({ filePath: cardPath, confirm: true });
  assert.equal(importedLocal.ok, true);
  assert.equal(importedLocal.livewareUrl, null);

  const createdLocal = await vanilla.createAuthoredCard({
    name: "Lin",
    description: "Warm lantern keeper at the harbor tavern.",
    firstMes: "Rain taps against the window as Lin sets down a warm cup of tea.",
    confirm: true,
  });
  assert.equal(createdLocal.ok, true);
  assert.equal(createdLocal.livewareUrl, null);

  // 2. Cloud Liveware instance (apps.json fallback) -> verified livewareUrl
  await fs.writeFile(
    path.join(stateRoot, "apps.json"),
    JSON.stringify({ _mode: "vanilla-st", vanilla: { domain: "cloud-tavern.apps.clawling.io" } }),
  );
  const importedCloud = await vanilla.importCharacter({ filePath: cardPath, confirm: true });
  assert.equal(importedCloud.ok, true);
  assert.equal(importedCloud.livewareUrl, "https://cloud-tavern.apps.clawling.io/");

  const createdCloud = await vanilla.createAuthoredCard({
    name: "Shen",
    description: "Quiet archivist watching over midnight guests.",
    firstMes: "The brass bell chimes softly as Shen looks up from the ledger.",
    confirm: true,
  });
  assert.equal(createdCloud.ok, true);
  assert.equal(createdCloud.livewareUrl, "https://cloud-tavern.apps.clawling.io/");
});

test("nora.status MCP tool registration description advertises verified livewareUrl", async () => {
  const serverPath = new URL("../src/server.ts", import.meta.url);
  const src = await fs.readFile(serverPath, "utf8");
  const statusLine = src.split("\n").find((line) => line.includes('server.tool("nora.status"'));
  assert.ok(statusLine, "Expected server.tool(\"nora.status\", ...) in src/server.ts");
  assert.match(statusLine, /verified\s+livewareUrl/i);
});
