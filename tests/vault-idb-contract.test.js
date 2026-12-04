"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const VaultIDB = require("../tools/bigo-vault-idb.js");

test("экспортирует versioned IndexedDB adapter и migration operations", () => {
  assert.equal(VaultIDB.DATABASE_NAME, "bigo-workbench-v5");
  assert.equal(VaultIDB.DATABASE_VERSION, 1);
  for (const name of [
    "openDatabase",
    "closeDatabase",
    "deleteDatabase",
    "readActive",
    "readActiveForMigrationVerification",
    "compareAndSwap",
    "writeStaging",
    "readStagingRecord",
    "readStaging",
    "deleteStaging",
    "discardStagingIfUnpromoted",
    "promoteStaging",
    "readMigrationState",
    "clearMigrationState"
  ]) {
    assert.equal(typeof VaultIDB[name], "function", name + " должен быть экспортирован");
  }
});

test("отклоняет небезопасное имя database до обращения к IndexedDB", () => {
  for (const value of ["../private", "name with spaces", "", "x".repeat(121), null]) {
    assert.throws(() => VaultIDB.openDatabase(value), /Имя IndexedDB/);
  }
});

test("fail-closed при недоступном IndexedDB в Node/browser runtime", () => {
  const previous = globalThis.indexedDB;
  try {
    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      writable: true,
      value: undefined
    });
    assert.throws(() => VaultIDB.openDatabase("bigo-test-db"), /IndexedDB недоступен/);
  } finally {
    if (previous === undefined) {
      delete globalThis.indexedDB;
    } else {
      Object.defineProperty(globalThis, "indexedDB", {
        configurable: true,
        writable: true,
        value: previous
      });
    }
  }
});

test("отклоняет отрицательную или некорректную ожидаемую revision до транзакции", () => {
  assert.throws(
    () => VaultIDB.compareAndSwap(null, { vaultId: null, revision: -1 }, {}),
    /неотрицательным целым числом/
  );
  assert.throws(
    () => VaultIDB.compareAndSwap(null, { vaultId: "vault-id", revision: 0 }, {}),
    /vaultId=null/
  );
  assert.throws(
    () => VaultIDB.promoteStaging(null, {
      token: "migration-token-123456",
      expectedVaultId: "vault-id",
      expectedRevision: NaN
    }),
    /неотрицательным целым числом/
  );
  assert.throws(
    () => VaultIDB.clearMigrationState(null, { vaultId: null, revision: 0 }),
    /положительную active revision/
  );
});

test("отклоняет невалидный migration token до доступа к базе", async () => {
  assert.throws(
    () => VaultIDB.writeStaging(null, "short", {}),
    /Migration token/
  );
  await assert.rejects(
    () => VaultIDB.readStaging(null, "short"),
    /Migration token/
  );
  assert.throws(
    () => VaultIDB.deleteStaging(null, "short"),
    /Migration token/
  );
  assert.throws(
    () => VaultIDB.promoteStaging(null, {
      token: "short",
      expectedVaultId: null,
      expectedRevision: 0
    }),
    /Migration token/
  );
});

test("не принимает неоткрытый объект вместо BI&GO v5 database", () => {
  assert.throws(
    () => VaultIDB.inspectDatabase({}),
    /открытый экземпляр BI&GO v5 IndexedDB/
  );
});
