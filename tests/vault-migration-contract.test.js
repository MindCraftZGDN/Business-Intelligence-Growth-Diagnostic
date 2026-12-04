"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Migration = require("../tools/bigo-vault-migration.js");

function makeState(version = 4) {
  return {
    schemaVersion: version,
    diagnostic: Array.from({ length: 9 }, () => ({})),
    finance: {},
    financeProvided: {},
    priorities: [],
    initiatives: [],
    decisions: []
  };
}

function makeStorage(values = {}) {
  const map = new Map(Object.entries(values));
  return {
    get length() { return map.size; },
    key(index) { return Array.from(map.keys())[index] ?? null; },
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { map.set(String(key), String(value)); },
    removeItem(key) { map.delete(key); },
    entries() { return Array.from(map.entries()); }
  };
}

test("exports fixed legacy keys and explicit migration/recovery methods", () => {
  assert.deepEqual(Migration.STORAGE_KEYS, [
    "bigo_workbench_alpha_v4",
    "bigo_workbench_alpha_v3",
    "bigo_workbench_alpha_v2",
    "bigo_workbench_alpha_v1"
  ]);
  assert.equal(Migration.RECOVERY_PREFIX, "bigo_workbench_recovery_backup_");
  assert.equal(typeof Migration.migrateV4ToV5, "function");
  assert.equal(typeof Migration.discardUnpromotedStaging, "function");
  assert.equal(typeof Migration.resumeCleanup, "function");
});

test("requires explicit confirmation before discarding an unpromoted staging record", async () => {
  await assert.rejects(
    () => Migration.discardUnpromotedStaging({
      confirmDiscard: false
    }),
    /confirmDiscard=true/
  );
});

test("validates normalized v4 and encrypted v5 state structures", () => {
  assert.equal(Migration.validateV4State(makeState(4)).schemaVersion, 4);
  assert.equal(Migration.validateV5State(makeState(5)).schemaVersion, 5);
  assert.throws(() => Migration.validateV4State(makeState(3)), /нормализованным Workbench v4/);
  assert.throws(() => Migration.validateV5State(makeState(4)), /схеме Workbench v5/);
  assert.throws(() => Migration.validateV4State({ schemaVersion: 4, diagnostic: [] }), /нормализованным Workbench v4/);
});

test("validates legacy schemaVersion exactly and treats a missing version as v1", () => {
  assert.equal(Migration.validateSourceRaw(JSON.stringify({ schemaVersion: 4 })), 4);
  assert.equal(Migration.validateSourceRaw(JSON.stringify({})), 1);
  assert.throws(
    () => Migration.validateSourceRaw(JSON.stringify({ schemaVersion: 5 })),
    /некорректную schemaVersion/
  );
  assert.throws(
    () => Migration.validateSourceRaw(JSON.stringify({ schemaVersion: "4" })),
    /некорректную schemaVersion/
  );
});

test("captures only explicit legacy keys and identifies recovery/unknown BI&GO namespace keys", () => {
  const storage = makeStorage({
    bigo_workbench_alpha_v4: "{\"schemaVersion\":4}",
    bigo_workbench_alpha_v2: "{\"schemaVersion\":2}",
    "bigo_workbench_recovery_backup_bigo_workbench_alpha_v3": "corrupt plaintext",
    bigo_workbench_experimental: "unknown"
  });
  const snapshot = Migration.captureLegacyStorage(storage);
  assert.equal(snapshot.entries.length, 4);
  assert.equal(snapshot.entries[0].value, "{\"schemaVersion\":4}");
  assert.equal(snapshot.entries[1].value, null);
  assert.deepEqual(snapshot.recoveryKeys, ["bigo_workbench_recovery_backup_bigo_workbench_alpha_v3"]);
  assert.deepEqual(snapshot.unknownWorkbenchKeys, ["bigo_workbench_experimental"]);
});

test("blocks migration without explicit backup and legacy-tab acknowledgements before using dependencies", async () => {
  const raw = JSON.stringify({ schemaVersion: 4 });
  await assert.rejects(
    () => Migration.migrateV4ToV5({
      state: makeState(4),
      sourceKey: Migration.STORAGE_KEYS[0],
      sourceRaw: raw,
      storage: makeStorage({ [Migration.STORAGE_KEYS[0]]: raw }),
      passphrase: "Long Enough Migration Phrase 2026!",
      backupConfirmed: false,
      legacyTabsClosed: true
    }),
    /явное подтверждение/
  );
  await assert.rejects(
    () => Migration.migrateV4ToV5({
      state: makeState(4),
      sourceKey: Migration.STORAGE_KEYS[0],
      sourceRaw: raw,
      storage: makeStorage({ [Migration.STORAGE_KEYS[0]]: raw }),
      passphrase: "Long Enough Migration Phrase 2026!",
      backupConfirmed: true,
      legacyTabsClosed: false
    }),
    /закрытия всех вкладок v4/
  );
});

test("requires the same v4 normalizer used by loadState before accessing the vault", async () => {
  const raw = JSON.stringify(makeState(4));
  const options = {
    state: makeState(4),
    sourceKey: Migration.STORAGE_KEYS[0],
    sourceRaw: raw,
    storage: makeStorage({ [Migration.STORAGE_KEYS[0]]: raw }),
    passphrase: "Long Enough Migration Phrase 2026!",
    backupConfirmed: true,
    legacyTabsClosed: true
  };
  await assert.rejects(
    () => Migration.migrateV4ToV5(options),
    /normalizeSource/
  );
});

test("cleanup manifest accepts only ordered exact legacy keys and string/null values", () => {
  const entries = Migration.STORAGE_KEYS.map((key, index) => ({
    key,
    value: index === 0 ? "source-raw-snapshot" : null
  }));
  const valid = {
    format: Migration.CLEANUP_FORMAT,
    version: 1,
    sourceKey: Migration.STORAGE_KEYS[0],
    sourceSchemaVersion: 4,
    entries
  };
  assert.equal(Migration.validateCleanupManifest(valid), valid);
  assert.throws(
    () => Migration.validateCleanupManifest({ ...valid, entries: entries.slice(1) }),
    /структуру/
  );
  assert.throws(
    () => Migration.validateCleanupManifest({
      ...valid,
      entries: [{ key: "unknown", value: "secret" }, ...entries.slice(1)]
    }),
    /unknown key|неизвестный ключ/
  );
});

test("cleanup snapshot equality detects legacy value changes and new recovery backups", () => {
  const before = Migration.captureLegacyStorage(makeStorage({
    bigo_workbench_alpha_v4: "{\"schemaVersion\":4}"
  }));
  const same = Migration.captureLegacyStorage(makeStorage({
    bigo_workbench_alpha_v4: "{\"schemaVersion\":4}"
  }));
  const changed = Migration.captureLegacyStorage(makeStorage({
    bigo_workbench_alpha_v4: "{\"schemaVersion\":4,\"changed\":true}"
  }));
  const recovery = Migration.captureLegacyStorage(makeStorage({
    bigo_workbench_alpha_v4: "{\"schemaVersion\":4}",
    "bigo_workbench_recovery_backup_bigo_workbench_alpha_v4": "raw"
  }));
  assert.deepEqual(before.entries, same.entries);
  assert.notDeepEqual(before.entries, changed.entries);
  assert.equal(recovery.recoveryKeys.length, 1);
});
