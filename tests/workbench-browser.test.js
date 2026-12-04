"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const core = require("../tools/bigo-core.js");

let playwright = null;
try {
  playwright = require("playwright");
} catch {
  // Playwright is optional for the fast Node-only suite; CI installs it in the browser job.
}

const browserName = process.env.BIGO_BROWSER || "chromium";
const browserType = playwright && playwright[browserName];

if (!browserType) {
  test("Workbench browser E2E prerequisites", { skip: "Playwright не установлен или не выбран поддерживаемый браузер; сценарии выполняются отдельной CI-задачей." }, () => {});
} else {
  const toolsDir = path.join(__dirname, "..", "tools");
  let server;
  let browser;
  let baseUrl;

  test.before(async () => {
    server = http.createServer((req, res) => {
      const pathname = new URL(req.url, "http://127.0.0.1").pathname;
      const files = {
        "/bi-go-workbench.html": ["bi-go-workbench.html", "text/html; charset=utf-8"],
        "/bigo-core.js": ["bigo-core.js", "text/javascript; charset=utf-8"],
        "/bigo-vault-crypto.js": ["bigo-vault-crypto.js", "text/javascript; charset=utf-8"],
        "/bigo-vault-idb.js": ["bigo-vault-idb.js", "text/javascript; charset=utf-8"],
        "/bigo-vault-migration.js": ["bigo-vault-migration.js", "text/javascript; charset=utf-8"],
        "/bigo-vault-session.js": ["bigo-vault-session.js", "text/javascript; charset=utf-8"]
      };
      const entry = files[pathname];
      if (!entry) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
      fs.readFile(path.join(toolsDir, entry[0]), (error, content) => {
        if (error) {
          res.writeHead(500);
          res.end("Unable to read test fixture");
          return;
        }
        res.writeHead(200, { "content-type": entry[1], "cache-control": "no-store" });
        res.end(content);
      });
    });

    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    baseUrl = "http://127.0.0.1:" + address.port;
    browser = await browserType.launch({ headless: true });
  });

  test.after(async () => {
    if (browser) await browser.close();
    if (server) await new Promise(resolve => server.close(resolve));
  });

  async function withPage(run, beforeNavigation, viewport) {
    const context = await browser.newContext({
      acceptDownloads: true,
      viewport: viewport || { width: 1280, height: 800 }
    });
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", error => pageErrors.push(error.message));
    try {
      if (beforeNavigation) await beforeNavigation(context, page);
      await page.goto(baseUrl + "/bi-go-workbench.html", { waitUntil: "load" });
      await page.locator("header h1").waitFor({ state: "visible" });
      await run(page);
      assert.deepEqual(pageErrors, [], "Необработанные ошибки браузера: " + pageErrors.join("\n"));
    } finally {
      await context.close();
    }
  }

  test("Vault v5 envelope работает в реальном browser Web Crypto без plaintext persistence", async () => {
    await withPage(async page => {
      assert.equal(await page.evaluate(() => window.isSecureContext), true);
      await page.addScriptTag({ url: baseUrl + "/bigo-vault-crypto.js" });

      const result = await page.evaluate(async () => {
        const api = window.BigoVaultCrypto;
        const passphrase = "Browser Vault Test Phrase 2026!";
        const payload = JSON.stringify({
          schemaVersion: 5,
          diagnostic: [{ note: "browser-only encrypted fixture" }],
          finance: { revenue: 98765 }
        });
        const context = await api.createVaultContext(passphrase);
        const envelope = await api.seal(payload, context, 1);
        const opened = await api.open(envelope, passphrase);
        let wrongPasswordRejected = false;
        try {
          await api.open(envelope, "Wrong Browser Vault Phrase 2026!");
        } catch (error) {
          wrongPasswordRejected = /Не удалось открыть vault/.test(error.message);
        }
        const tampered = { ...envelope, revision: 2 };
        let aadTamperingRejected = false;
        try {
          await api.open(tampered, passphrase);
        } catch (error) {
          aadTamperingRejected = /Не удалось открыть vault/.test(error.message);
        }
        return {
          secureContext: window.isSecureContext,
          subtleCrypto: !!(window.crypto && window.crypto.subtle),
          extractable: context.key.extractable,
          plaintextRoundTrip: opened.plaintext === payload,
          wrongPasswordRejected,
          aadTamperingRejected,
          envelopeContainsPlaintext: JSON.stringify(envelope).includes(payload),
          storageValue: localStorage.getItem("bigo_workbench_alpha_v4")
        };
      });

      assert.equal(result.secureContext, true);
      assert.equal(result.subtleCrypto, true);
      assert.equal(result.extractable, false);
      assert.equal(result.plaintextRoundTrip, true);
      assert.equal(result.wrongPasswordRejected, true);
      assert.equal(result.aadTamperingRejected, true);
      assert.equal(result.envelopeContainsPlaintext, false);
      assert.equal(result.storageValue, null, "Изолированный crypto test не должен писать plaintext/local vault в Workbench storage.");
    });
  });

  test("IndexedDB vault adapter сериализует конкурентные записи и защищает migration cleanup", async () => {
    await withPage(async page => {
      assert.equal(await page.evaluate(() => window.isSecureContext), true);
      await page.addScriptTag({ url: baseUrl + "/bigo-vault-crypto.js" });
      await page.addScriptTag({ url: baseUrl + "/bigo-vault-idb.js" });

      const result = await page.evaluate(async () => {
        const cryptoApi = window.BigoVaultCrypto;
        const idbApi = window.BigoVaultIDB;
        const nameBytes = new Uint8Array(16);
        crypto.getRandomValues(nameBytes);
        const databaseName = "bigo-v5-test-" + Array.from(nameBytes, b => b.toString(16).padStart(2, "0")).join("");
        let firstDb = null;
        let secondDb = null;

        try {
          firstDb = await idbApi.openDatabase(databaseName);
          secondDb = await idbApi.openDatabase(databaseName);

          const oldPassphrase = "IndexedDB Adapter Original Phrase 2026!";
          const oldContext = await cryptoApi.createVaultContext(oldPassphrase);
          const initialEnvelope = await cryptoApi.seal(JSON.stringify({ value: "initial" }), oldContext, 1);
          const initialWrite = await idbApi.compareAndSwap(firstDb, {
            vaultId: null,
            revision: 0
          }, initialEnvelope);
          const initialRead = await idbApi.readActive(secondDb);

          const temporaryVaultContext = await cryptoApi.createVaultContext("Temporary Staging Guard Phrase 2026!");
          const temporaryStagingEnvelope = await cryptoApi.seal(JSON.stringify({ value: "staging-lock" }), temporaryVaultContext, 1);
          const temporaryStagingToken = "temporary-cas-staging-guard";
          await idbApi.writeStaging(firstDb, temporaryStagingToken, temporaryStagingEnvelope);
          const blockedCandidate = await cryptoApi.seal(JSON.stringify({ value: "must-wait-for-migration" }), oldContext, 2);
          let casBlockedByStaging = false;
          try {
            await idbApi.compareAndSwap(firstDb, {
              vaultId: oldContext.vaultId,
              revision: 1
            }, blockedCandidate);
          } catch (error) {
            casBlockedByStaging = error.name === "VaultStorageError";
          }
          await idbApi.deleteStaging(firstDb, temporaryStagingToken);

          const candidateA = await cryptoApi.seal(JSON.stringify({ value: "writer-A" }), oldContext, 2);
          const candidateB = await cryptoApi.seal(JSON.stringify({ value: "writer-B" }), oldContext, 2);
          const concurrentResults = await Promise.allSettled([
            idbApi.compareAndSwap(firstDb, { vaultId: oldContext.vaultId, revision: 1 }, candidateA),
            idbApi.compareAndSwap(secondDb, { vaultId: oldContext.vaultId, revision: 1 }, candidateB)
          ]);
          const fulfilledCount = concurrentResults.filter(x => x.status === "fulfilled").length;
          const rejected = concurrentResults.filter(x => x.status === "rejected");
          const conflictCount = rejected.filter(x => x.reason && x.reason.name === "VaultConflictError").length;
          const concurrentWinner = await idbApi.readActive(firstDb);
          const winnerPlaintext = (await cryptoApi.open(concurrentWinner, oldPassphrase)).plaintext;

          const newPassphrase = "IndexedDB Migrated Vault Phrase 2026!";
          const newContext = await cryptoApi.createVaultContext(newPassphrase);
          const stagedEnvelope = await cryptoApi.seal(JSON.stringify({ value: "migrated" }), newContext, 1);
          const cleanupManifestEnvelope = await cryptoApi.seal(JSON.stringify({
            format: "bigo-v4-plaintext-cleanup-manifest",
            version: 1,
            sourceKey: "bigo_workbench_alpha_v4",
            sourceSchemaVersion: 4,
            entries: [
              { key: "bigo_workbench_alpha_v4", value: "legacy-v4-snapshot" },
              { key: "bigo_workbench_alpha_v3", value: null },
              { key: "bigo_workbench_alpha_v2", value: null },
              { key: "bigo_workbench_alpha_v1", value: null }
            ]
          }), newContext, 2);
          const tokenBytes = new Uint8Array(16);
          crypto.getRandomValues(tokenBytes);
          const token = Array.from(tokenBytes, b => b.toString(16).padStart(2, "0")).join("");

          await idbApi.writeStaging(firstDb, token, stagedEnvelope);
          const stagedRead = await idbApi.readStaging(secondDb, token);
          let wrongTokenRejected = false;
          try {
            await idbApi.promoteStaging(firstDb, {
              token: token + "wrong",
              expectedVaultId: concurrentWinner.vaultId,
              expectedRevision: 2,
              cleanupManifest: cleanupManifestEnvelope
            });
          } catch (error) {
            wrongTokenRejected = error.name === "VaultConflictError";
          }
          const beforePromotion = await idbApi.readActive(secondDb);

          const promotion = await idbApi.promoteStaging(firstDb, {
            token,
            expectedVaultId: concurrentWinner.vaultId,
            expectedRevision: 2,
            cleanupManifest: cleanupManifestEnvelope
          });
          const migrationState = await idbApi.readMigrationState(secondDb);
          let normalReadBlocked = false;
          try {
            await idbApi.readActive(secondDb);
          } catch (error) {
            normalReadBlocked = error.name === "VaultStorageError";
          }
          const migrationVerification = await idbApi.readActiveForMigrationVerification(secondDb, {
            vaultId: newContext.vaultId,
            revision: 1
          });
          const migrationPlaintext = (await cryptoApi.open(migrationVerification, newPassphrase)).plaintext;

          const attemptedUpdate = await cryptoApi.seal(JSON.stringify({ value: "must-not-write" }), newContext, 2);
          let writeBlockedDuringCleanup = false;
          try {
            await idbApi.compareAndSwap(firstDb, {
              vaultId: newContext.vaultId,
              revision: 1
            }, attemptedUpdate);
          } catch (error) {
            writeBlockedDuringCleanup = error.name === "VaultStorageError";
          }

          let mismatchedCleanupRejected = false;
          try {
            await idbApi.clearMigrationState(firstDb, {
              vaultId: oldContext.vaultId,
              revision: 1
            });
          } catch (error) {
            mismatchedCleanupRejected = error.name === "VaultConflictError";
          }
          const markerBeforeClear = await idbApi.readMigrationState(firstDb);
          const cleared = await idbApi.clearMigrationState(firstDb, {
            vaultId: newContext.vaultId,
            revision: 1
          });
          const markerAfterClear = await idbApi.readMigrationState(secondDb);
          const finalActive = await idbApi.readActive(secondDb);
          const postCleanupUpdate = await cryptoApi.seal(JSON.stringify({ value: "after-cleanup" }), newContext, 2);
          const postCleanupWrite = await idbApi.compareAndSwap(firstDb, {
            vaultId: newContext.vaultId,
            revision: 1
          }, postCleanupUpdate);

          return {
            initialWriteRevision: initialWrite.revision,
            initialReadRevision: initialRead.revision,
            casBlockedByStaging,
            fulfilledCount,
            conflictCount,
            winnerRevision: concurrentWinner.revision,
            winnerValue: JSON.parse(winnerPlaintext).value,
            stagedReadValue: stagedRead.vaultId,
            expectedStagedVaultId: newContext.vaultId,
            wrongTokenRejected,
            beforePromotionVaultId: beforePromotion.vaultId,
            oldVaultId: oldContext.vaultId,
            promotionCleanupPending: promotion.cleanupPending,
            migrationState: migrationState.stage,
            cleanupManifestVaultId: migrationState.cleanupManifest.vaultId,
            cleanupManifestRevision: migrationState.cleanupManifest.revision,
            normalReadBlocked,
            migrationVerifiedVaultId: migrationVerification.vaultId,
            migrationPlaintextValue: JSON.parse(migrationPlaintext).value,
            writeBlockedDuringCleanup,
            mismatchedCleanupRejected,
            markerBeforeClear: markerBeforeClear.stage,
            cleared,
            markerAfterClear,
            finalActiveVaultId: finalActive.vaultId,
            finalActiveRevision: finalActive.revision,
            postCleanupWriteRevision: postCleanupWrite.revision
          };
        } finally {
          if (secondDb) secondDb.close();
          if (firstDb) firstDb.close();
          await idbApi.deleteDatabase(databaseName);
        }
      });

      assert.equal(result.initialWriteRevision, 1);
      assert.equal(result.initialReadRevision, 1);
      assert.equal(result.casBlockedByStaging, true);
      assert.equal(result.fulfilledCount, 1, "Ровно одна вкладка должна записать revision 2.");
      assert.equal(result.conflictCount, 1, "Вторая вкладка должна получить явный conflict.");
      assert.equal(result.winnerRevision, 2);
      assert.ok(["writer-A", "writer-B"].includes(result.winnerValue));
      assert.equal(result.stagedReadValue, result.expectedStagedVaultId);
      assert.equal(result.wrongTokenRejected, true);
      assert.equal(result.beforePromotionVaultId, result.oldVaultId);
      assert.equal(result.promotionCleanupPending, true);
      assert.equal(result.migrationState, "cleanupPending");
      assert.equal(result.cleanupManifestVaultId, result.expectedStagedVaultId);
      assert.equal(result.cleanupManifestRevision, 2);
      assert.equal(result.normalReadBlocked, true);
      assert.equal(result.migrationVerifiedVaultId, result.expectedStagedVaultId);
      assert.equal(result.migrationPlaintextValue, "migrated");
      assert.equal(result.writeBlockedDuringCleanup, true);
      assert.equal(result.mismatchedCleanupRejected, true);
      assert.equal(result.markerBeforeClear, "cleanupPending");
      assert.equal(result.cleared, true);
      assert.equal(result.markerAfterClear, null);
      assert.equal(result.finalActiveVaultId, result.expectedStagedVaultId);
      assert.equal(result.finalActiveRevision, 1);
      assert.equal(result.postCleanupWriteRevision, 2);
    });
  });

  test("Миграция v4→v5 требует opt-in, проверяет snapshot и восстанавливается после частичного cleanup", async () => {
    await withPage(async page => {
      assert.equal(await page.evaluate(() => window.isSecureContext), true);
      await page.addScriptTag({ url: baseUrl + "/bigo-vault-crypto.js" });
      await page.addScriptTag({ url: baseUrl + "/bigo-vault-idb.js" });
      await page.addScriptTag({ url: baseUrl + "/bigo-vault-migration.js" });

      const result = await page.evaluate(async () => {
        const cryptoApi = window.BigoVaultCrypto;
        const idbApi = window.BigoVaultIDB;
        const migrationApi = window.BigoVaultMigration;
        const keys = migrationApi.STORAGE_KEYS;

        class MemoryStorage {
          constructor(values) {
            this.map = new Map(Object.entries(values || {}));
            this.failKey = null;
            this.failOnce = false;
          }
          get length() { return this.map.size; }
          key(index) { return Array.from(this.map.keys())[index] ?? null; }
          getItem(key) { return this.map.has(key) ? this.map.get(key) : null; }
          setItem(key, value) { this.map.set(String(key), String(value)); }
          removeItem(key) {
            if (this.failOnce && key === this.failKey) {
              this.failOnce = false;
              throw new DOMException("Simulated storage failure", "QuotaExceededError");
            }
            this.map.delete(key);
          }
        }

        function makeState(note) {
          return {
            schemaVersion: 4,
            diagnostic: Array.from({ length: 9 }, (_, index) => ({
              area_id: "D0" + (index + 1),
              score: "3",
              source: "E01",
              note
            })),
            finance: { leads: 17, conversionPct: 12, averageOrderValue: 90 },
            financeProvided: { leads: true, conversionPct: true, averageOrderValue: true },
            priorities: [],
            initiatives: [],
            decisions: []
          };
        }

        function newDatabaseName(label) {
          const bytes = new Uint8Array(12);
          crypto.getRandomValues(bytes);
          return "bigo-v5-migration-" + label + "-" +
            Array.from(bytes, value => value.toString(16).padStart(2, "0")).join("");
        }

        async function openFreshDb(label) {
          return idbApi.openDatabase(newDatabaseName(label));
        }

        const passphrase = "V4 to V5 Migration Strong Phrase 2026!";
        const stateA = makeState("successful migration");
        // This ID was generated by the original v4 loadState() call because raw legacy input omitted it.
        stateA.priorities = [{ id: "generated-on-original-load", name: "Legacy priority without stored ID" }];
        const sourceA = {
          ...stateA,
          priorities: [{ name: "Legacy priority without stored ID" }]
        };
        const rawA = JSON.stringify(sourceA);
        const normalizeSourceA = raw => ({
          ...raw,
          priorities: (raw.priorities || []).map((item, index) => ({
            ...item,
            id: "generated-on-migration-normalization-" + index
          }))
        });
        const storageA = new MemoryStorage({
          [keys[0]]: rawA,
          [keys[1]]: JSON.stringify({ schemaVersion: 3, legacy: true })
        });

        const mismatchedStorage = new MemoryStorage({ [keys[0]]: rawA });
        const mismatchedDb = await openFreshDb("mismatch");
        let sourceMismatchRejected = false;
        try {
          const changedState = {
            ...stateA,
            diagnostic: stateA.diagnostic.map((row, index) =>
              index === 0 ? { ...row, note: "state differs from raw" } : row
            )
          };
          await migrationApi.migrateV4ToV5({
            db: mismatchedDb,
            storage: mismatchedStorage,
            state: changedState,
            sourceKey: keys[0],
            sourceRaw: rawA,
            normalizeSource: normalizeSourceA,
            passphrase,
            backupConfirmed: true,
            legacyTabsClosed: true
          });
        } catch (error) {
          sourceMismatchRejected = error.name === "MigrationConflictError";
        }
        const mismatchActive = await idbApi.readActive(mismatchedDb);
        const mismatchStaging = await idbApi.readStagingRecord(mismatchedDb);
        const mismatchStoragePreserved = mismatchedStorage.getItem(keys[0]) === rawA;
        mismatchedDb.close();
        await idbApi.deleteDatabase(mismatchedDb.name);

        const dbA = await openFreshDb("success");
        let happy;
        try {
          happy = await migrationApi.migrateV4ToV5({
            db: dbA,
            storage: storageA,
            state: stateA,
            sourceKey: keys[0],
            sourceRaw: rawA,
            normalizeSource: normalizeSourceA,
            passphrase,
            backupConfirmed: true,
            legacyTabsClosed: true
          });
          const active = await idbApi.readActive(dbA);
          const opened = await cryptoApi.open(active, passphrase);
          const migratedState = JSON.parse(opened.plaintext);
          happy = {
            ...happy,
            activeRevision: active.revision,
            schemaVersion: migratedState.schemaVersion,
            preservedNote: migratedState.diagnostic[0].note,
            currentKey: storageA.getItem(keys[0]),
            legacyKey: storageA.getItem(keys[1]),
            migrationMarker: await idbApi.readMigrationState(dbA)
          };
        } finally {
          dbA.close();
          await idbApi.deleteDatabase(dbA.name);
        }

        const stateB = makeState("resume after partial cleanup");
        const rawB = JSON.stringify(stateB);
        const storageB = new MemoryStorage({
          [keys[0]]: rawB,
          [keys[1]]: JSON.stringify({ schemaVersion: 3, legacy: "snapshot-b" })
        });
        storageB.failKey = keys[1];
        storageB.failOnce = true;
        const dbB = await openFreshDb("resume");
        let partial;
        let wrongPasswordRejected = false;
        let resumed;
        try {
          try {
            await migrationApi.migrateV4ToV5({
              db: dbB,
              storage: storageB,
              state: stateB,
              sourceKey: keys[0],
              sourceRaw: rawB,
              normalizeSource: raw => raw,
              passphrase,
              backupConfirmed: true,
              legacyTabsClosed: true
            });
          } catch (error) {
            partial = {
              name: error.name,
              cleanupPending: error.cleanupPending === true,
              currentKeyAfterFailure: storageB.getItem(keys[0]),
              legacyKeyAfterFailure: storageB.getItem(keys[1]),
              normalReadBlocked: false,
              marker: await idbApi.readMigrationState(dbB)
            };
            partial.cleanupManifestContainsPlaintext =
              JSON.stringify(partial.marker.cleanupManifest).includes(rawB) ||
              JSON.stringify(partial.marker.cleanupManifest).includes("snapshot-b");
            try {
              await idbApi.readActive(dbB);
            } catch (readError) {
              partial.normalReadBlocked = readError.name === "VaultStorageError";
            }
          }

          try {
            await migrationApi.resumeCleanup({
              db: dbB,
              storage: storageB,
              passphrase: "Wrong Migration Password Phrase 2026!"
            });
          } catch (error) {
            wrongPasswordRejected = /Не удалось открыть vault/.test(error.message);
          }

          resumed = await migrationApi.resumeCleanup({ db: dbB, storage: storageB, passphrase });
          resumed = {
            ...resumed,
            currentKey: storageB.getItem(keys[0]),
            legacyKey: storageB.getItem(keys[1]),
            marker: await idbApi.readMigrationState(dbB)
          };
        } finally {
          dbB.close();
          await idbApi.deleteDatabase(dbB.name);
        }

        const stateC = makeState("changed by a stale legacy tab");
        const rawC = JSON.stringify(stateC);
        const oldV3 = JSON.stringify({ schemaVersion: 3, note: "expected legacy value" });
        const changedV3 = JSON.stringify({ schemaVersion: 3, note: "newer write by old tab" });
        const storageC = new MemoryStorage({ [keys[0]]: rawC, [keys[1]]: oldV3 });
        storageC.failKey = keys[1];
        storageC.failOnce = true;
        const dbC = await openFreshDb("conflict");
        let changedWrite;
        try {
          try {
            await migrationApi.migrateV4ToV5({
              db: dbC,
              storage: storageC,
              state: stateC,
              sourceKey: keys[0],
              sourceRaw: rawC,
              normalizeSource: raw => raw,
              passphrase,
              backupConfirmed: true,
              legacyTabsClosed: true
            });
          } catch (error) {
            // Partial cleanup is expected: the first key was removed, the second failed.
          }
          storageC.setItem(keys[1], changedV3);
          let staleWriteRejected = false;
          try {
            await migrationApi.resumeCleanup({ db: dbC, storage: storageC, passphrase });
          } catch (error) {
            staleWriteRejected = error.name === "MigrationConflictError";
          }
          changedWrite = {
            staleWriteRejected,
            changedValuePreserved: storageC.getItem(keys[1]) === changedV3,
            markerStillPending: (await idbApi.readMigrationState(dbC))?.stage === "cleanupPending"
          };
          storageC.setItem(keys[1], oldV3);
          const finalResume = await migrationApi.resumeCleanup({ db: dbC, storage: storageC, passphrase });
          changedWrite.finalResumeComplete = finalResume.cleanupPending === false;
          changedWrite.legacyRemoved = storageC.getItem(keys[1]) === null;
        } finally {
          dbC.close();
          await idbApi.deleteDatabase(dbC.name);
        }

        const recoveryStorage = new MemoryStorage({
          [keys[0]]: rawA,
          ["bigo_workbench_recovery_backup_" + keys[0]]: "plaintext-recovery"
        });
        let recoveryBlocked = false;
        try {
          await migrationApi.migrateV4ToV5({
            db: null,
            storage: recoveryStorage,
            state: stateA,
            sourceKey: keys[0],
            sourceRaw: rawA,
            normalizeSource: normalizeSourceA,
            passphrase,
            backupConfirmed: true,
            legacyTabsClosed: true
          });
        } catch (error) {
          recoveryBlocked = error.name === "MigrationConflictError" &&
            recoveryStorage.getItem("bigo_workbench_recovery_backup_" + keys[0]) === "plaintext-recovery";
        }

        const dbD = await openFreshDb("orphan-staging");
        const stagingStorage = new MemoryStorage({ [keys[0]]: rawA });
        let orphanStaging;
        try {
          const orphanContext = await cryptoApi.createVaultContext("Orphan Staging Recovery Phrase 2026!");
          const orphanEnvelope = await cryptoApi.seal(JSON.stringify({ schemaVersion: 5 }), orphanContext, 1);
          const orphanToken = "orphan-staging-token-2026";
          await idbApi.writeStaging(dbD, orphanToken, orphanEnvelope);
          const discardedRecord = await migrationApi.discardUnpromotedStaging({
            db: dbD,
            confirmDiscard: true
          });
          orphanStaging = {
            ...discardedRecord,
            remainingRecord: await idbApi.readStagingRecord(dbD),
            activeVault: await idbApi.readActive(dbD),
            legacyValuePreserved: stagingStorage.getItem(keys[0]) === rawA
          };
        } finally {
          dbD.close();
          await idbApi.deleteDatabase(dbD.name);
        }

        const dbE = await openFreshDb("discard-promotion-race");
        const dbE2 = await idbApi.openDatabase(dbE.name);
        let raceOutcome;
        try {
          const racePassphrase = "Staging Promotion Race Phrase 2026!";
          const raceContext = await cryptoApi.createVaultContext(racePassphrase);
          const raceEnvelope = await cryptoApi.seal(JSON.stringify({ schemaVersion: 5, race: true }), raceContext, 1);
          const raceManifest = await cryptoApi.seal(JSON.stringify({
            format: "bigo-v4-plaintext-cleanup-manifest",
            version: 1,
            sourceKey: keys[0],
            sourceSchemaVersion: 4,
            entries: keys.map((key, index) => ({
              key,
              value: index === 0 ? "race-v4-snapshot" : null
            }))
          }), raceContext, 2);
          const raceToken = "promotion-discard-race-2026";
          await idbApi.writeStaging(dbE, raceToken, raceEnvelope);
          const raceResults = await Promise.allSettled([
            idbApi.promoteStaging(dbE, {
              token: raceToken,
              expectedVaultId: null,
              expectedRevision: 0,
              cleanupManifest: raceManifest
            }),
            migrationApi.discardUnpromotedStaging({
              db: dbE2,
              confirmDiscard: true
            })
          ]);
          const promoteSuccess = raceResults[0].status === "fulfilled";
          const discardSuccess = raceResults[1].status === "fulfilled" && raceResults[1].value.discarded === true;
          const raceMarker = await idbApi.readMigrationState(dbE);
          const raceStaging = await idbApi.readStagingRecord(dbE);
          let raceActiveVaultId = null;
          if (promoteSuccess) {
            const verified = await idbApi.readActiveForMigrationVerification(dbE, {
              vaultId: raceContext.vaultId,
              revision: 1
            });
            raceActiveVaultId = verified.vaultId;
          } else {
            const active = await idbApi.readActive(dbE);
            raceActiveVaultId = active ? active.vaultId : null;
          }
          raceOutcome = {
            fulfilledCount: raceResults.filter(item => item.status === "fulfilled").length,
            promoteSuccess,
            discardSuccess,
            markerPresent: raceMarker !== null,
            stagingRemoved: raceStaging === null,
            activeVaultId: raceActiveVaultId,
            expectedVaultId: promoteSuccess ? raceContext.vaultId : null,
            loserName: raceResults[promoteSuccess ? 1 : 0].reason?.name || null
          };
        } finally {
          dbE2.close();
          dbE.close();
          await idbApi.deleteDatabase(dbE.name);
        }

        return { happy, partial, wrongPasswordRejected, resumed, changedWrite, recoveryBlocked, orphanStaging,
          sourceMismatchRejected, mismatchActive, mismatchStaging, mismatchStoragePreserved, raceOutcome };
      });

      assert.equal(result.happy.revision, 1);
      assert.equal(result.happy.activeRevision, 1);
      assert.equal(result.happy.schemaVersion, 5);
      assert.equal(result.happy.preservedNote, "successful migration");
      assert.equal(result.happy.currentKey, null);
      assert.equal(result.happy.legacyKey, null);
      assert.equal(result.happy.migrationMarker, null);

      assert.equal(result.partial.name, "MigrationCleanupPendingError");
      assert.equal(result.partial.cleanupPending, true);
      assert.equal(result.partial.currentKeyAfterFailure, null);
      assert.notEqual(result.partial.legacyKeyAfterFailure, null);
      assert.equal(result.partial.normalReadBlocked, true);
      assert.equal(result.partial.marker.stage, "cleanupPending");
      assert.equal(result.partial.cleanupManifestContainsPlaintext, false);
      assert.equal(result.wrongPasswordRejected, true);
      assert.equal(result.resumed.revision, 1);
      assert.equal(result.resumed.cleanupPending, false);
      assert.equal(result.resumed.currentKey, null);
      assert.equal(result.resumed.legacyKey, null);
      assert.equal(result.resumed.marker, null);

      assert.equal(result.changedWrite.staleWriteRejected, true);
      assert.equal(result.changedWrite.changedValuePreserved, true);
      assert.equal(result.changedWrite.markerStillPending, true);
      assert.equal(result.changedWrite.finalResumeComplete, true);
      assert.equal(result.changedWrite.legacyRemoved, true);
      assert.equal(result.recoveryBlocked, true);
      assert.equal(result.orphanStaging.discarded, true);
      assert.equal(result.orphanStaging.cleanupPending, undefined);
      assert.equal(result.orphanStaging.remainingRecord, null);
      assert.equal(result.orphanStaging.activeVault, null);
      assert.equal(result.orphanStaging.legacyStorageUntouched, true);
      assert.equal(result.sourceMismatchRejected, true);
      assert.equal(result.mismatchActive, null);
      assert.equal(result.mismatchStaging, null);
      assert.equal(result.mismatchStoragePreserved, true);
      assert.equal(result.raceOutcome.fulfilledCount, 1);
      assert.notEqual(result.raceOutcome.promoteSuccess, result.raceOutcome.discardSuccess);
      assert.equal(result.raceOutcome.stagingRemoved, true);
      if (result.raceOutcome.promoteSuccess) {
        assert.equal(result.raceOutcome.markerPresent, true);
        assert.equal(result.raceOutcome.activeVaultId, result.raceOutcome.expectedVaultId);
      } else {
        assert.equal(result.raceOutcome.markerPresent, false);
        assert.equal(result.raceOutcome.activeVaultId, null);
      }
    });
  });

  test("Vault session controller выполняет unlock/save/conflict/remote lock и idle/absolute timeout", async () => {
    await withPage(async page => {
      assert.equal(await page.evaluate(() => window.isSecureContext), true);
      await page.addScriptTag({ url: baseUrl + "/bigo-vault-crypto.js" });
      await page.addScriptTag({ url: baseUrl + "/bigo-vault-idb.js" });
      await page.addScriptTag({ url: baseUrl + "/bigo-vault-session.js" });

      const result = await page.evaluate(async () => {
        const cryptoApi = window.BigoVaultCrypto;
        const idbApi = window.BigoVaultIDB;
        const sessionApi = window.BigoVaultSession;

        function makeState() {
          return {
            schemaVersion: 5,
            diagnostic: Array.from({ length: 9 }, (_, index) => ({
              area_id: "D0" + (index + 1),
              score: "3",
              source: "E01",
              note: "session test"
            })),
            finance: { leads: 10, conversionPct: 5, averageOrderValue: 100 },
            financeProvided: { leads: true, conversionPct: true, averageOrderValue: true },
            priorities: [],
            initiatives: [],
            decisions: []
          };
        }

        function randomName(prefix) {
          const bytes = new Uint8Array(10);
          crypto.getRandomValues(bytes);
          return prefix + "-" + Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
        }

        async function openDb(name) {
          return idbApi.openDatabase(name);
        }

        const dbName = randomName("bigo-session-controller");
        const channelName = randomName("bigo-session-channel");
        const dbA = await openDb(dbName);
        const dbB = await idbApi.openDatabase(dbName);
        const messages = [];
        const observer = new BroadcastChannel(channelName);
        observer.onmessage = event => messages.push(event.data);
        let remoteLockReason = null;
        let hadUnsavedAtRemoteLock = false;
        let conflictCount = 0;
        let sessionA = null;
        let sessionB = null;

        try {
          sessionA = sessionApi.createSession({
            db: dbA,
            cryptoApi,
            idbApi,
            channelName
          });
          sessionB = sessionApi.createSession({
            db: dbB,
            cryptoApi,
            idbApi,
            channelName,
            onConflict: () => { conflictCount += 1; },
            onLocked: event => {
              if (event.reason === "remote-lock") {
                remoteLockReason = event.reason;
                hadUnsavedAtRemoteLock = event.hadUnsavedChanges;
              }
            }
          });

          const lockedByDefault = sessionA.getStatus().locked && sessionB.getStatus().locked;
          const passphrase = "Session Controller Shared Vault Phrase 2026!";
          const created = await sessionA.createVault(passphrase, makeState());
          const unlockedB = await sessionB.unlock(passphrase);
          const stateA = sessionA.getState();
          stateA.finance.leads = 42;
          const savedA = await sessionA.save(stateA);
          await new Promise(resolve => setTimeout(resolve, 80));

          const staleB = sessionB.getStatus().stale;
          const stateB = sessionB.getState();
          stateB.finance.leads = 99;
          let conflictRejected = false;
          try {
            await sessionB.save(stateB);
          } catch (error) {
            conflictRejected = error.name === "VaultSessionConflictError";
          }
          const draftPreserved = sessionB.getDraft()?.finance.leads === 99;
          const savedValue = sessionA.getState().finance.leads;
          const revisionAfterSave = sessionA.getStatus().revision;

          sessionA.lock("manual");
          await new Promise(resolve => setTimeout(resolve, 80));
          const remoteLocked = sessionB.getStatus().locked;
          const remoteDraftCleared = !sessionB.isUnlocked();
          const lockCallbackObserved = remoteLockReason === "remote-lock";

          const allowedMessageShapes = messages.every(message => {
            const keys = Object.keys(message).sort().join(",");
            if (message.type === "LOCK") return keys === "reason,type,vaultId";
            if (message.type === "REVISION_CHANGED") return keys === "revision,type,vaultId";
            return false;
          });
          const noBusinessPayloadBroadcast = messages.every(message =>
            !Object.prototype.hasOwnProperty.call(message, "state") &&
            !Object.prototype.hasOwnProperty.call(message, "passphrase") &&
            !Object.prototype.hasOwnProperty.call(message, "key") &&
            !Object.prototype.hasOwnProperty.call(message, "plaintext")
          );

          sessionA.close();
          sessionB.close();
          observer.close();
          dbA.close();
          dbB.close();
          await idbApi.deleteDatabase(dbName);

          const idleDb = await openDb(randomName("bigo-session-idle"));
          let idleReason = null;
          const idleSession = sessionApi.createSession({
            db: idleDb,
            cryptoApi,
            idbApi,
            idleTimeoutMs: 120,
            absoluteTimeoutMs: 1000,
            createBroadcastChannel: () => null,
            document: null,
            onLocked: event => { idleReason = event.reason; }
          });
          await idleSession.createVault("Idle Timeout Controller Phrase 2026!", makeState());
          await new Promise(resolve => setTimeout(resolve, 180));
          const idleLocked = idleSession.getStatus().locked;
          idleSession.close();
          idleDb.close();
          await idbApi.deleteDatabase(idleDb.name);

          const absoluteDb = await openDb(randomName("bigo-session-absolute"));
          let absoluteReason = null;
          const absoluteSession = sessionApi.createSession({
            db: absoluteDb,
            cryptoApi,
            idbApi,
            idleTimeoutMs: 1000,
            absoluteTimeoutMs: 2000,
            createBroadcastChannel: () => null,
            document: null,
            onLocked: event => { absoluteReason = event.reason; }
          });
          await absoluteSession.createVault("Absolute Timeout Controller Phrase 2026!", makeState());
          let activityKeptSessionUnlocked = true;
          for (let index = 0; index < 8; index += 1) {
            await new Promise(resolve => setTimeout(resolve, 200));
            activityKeptSessionUnlocked = absoluteSession.touch() && activityKeptSessionUnlocked;
          }
          const unlockedBeforeAbsoluteDeadline = absoluteSession.isUnlocked();
          await new Promise(resolve => setTimeout(resolve, 500));
          const absoluteLocked = absoluteSession.getStatus().locked;
          absoluteSession.close();
          absoluteDb.close();
          await idbApi.deleteDatabase(absoluteDb.name);

          return {
            lockedByDefault,
            createdUnlocked: !created.locked,
            unlockedBOkay: !unlockedB.locked,
            staleB,
            conflictRejected,
            conflictCount,
            draftPreserved,
            savedValue,
            revisionAfterSave,
            remoteLocked,
            remoteDraftCleared,
            lockCallbackObserved,
            hadUnsavedAtRemoteLock,
            allowedMessageShapes,
            noBusinessPayloadBroadcast,
            idleLocked,
            idleReason,
            absoluteLocked,
            absoluteReason,
            activityKeptSessionUnlocked,
            unlockedBeforeAbsoluteDeadline
          };
        } catch (error) {
          if (sessionA) sessionA.close();
          if (sessionB) sessionB.close();
          observer.close();
          dbA.close();
          dbB.close();
          await idbApi.deleteDatabase(dbName).catch(() => {});
          throw error;
        }
      });

      assert.equal(result.lockedByDefault, true);
      assert.equal(result.createdUnlocked, true);
      assert.equal(result.unlockedBOkay, true);
      assert.equal(result.staleB, true);
      assert.equal(result.conflictRejected, true);
      assert.equal(result.conflictCount, 1);
      assert.equal(result.draftPreserved, true);
      assert.equal(result.savedValue, 42);
      assert.equal(result.revisionAfterSave, 2);
      assert.equal(result.remoteLocked, true);
      assert.equal(result.remoteDraftCleared, true);
      assert.equal(result.lockCallbackObserved, true);
      assert.equal(result.hadUnsavedAtRemoteLock, true);
      assert.equal(result.allowedMessageShapes, true);
      assert.equal(result.noBusinessPayloadBroadcast, true);
      assert.equal(result.idleLocked, true);
      assert.equal(result.idleReason, "idle-timeout");
      assert.equal(result.activityKeptSessionUnlocked, true);
      assert.equal(result.unlockedBeforeAbsoluteDeadline, true);
      assert.equal(result.absoluteLocked, true);
      assert.equal(result.absoluteReason, "absolute-timeout");
    });
  });

  test("Workbench загружается, пустые финансы не маскируются нулями, введённый ноль считается заполненным", async () => {
    await withPage(async page => {
      assert.equal(await page.locator("header h1").innerText(), "BI&GO Workbench");
      await page.locator('button[data-tab="finance"]').click();

      const initial = await page.locator("#finance-results").innerText();
      assert.match(initial, /недостаточно данных/i);

      await page.locator("#f-leads").fill("0");
      await page.locator("#f-conv").fill("0");
      await page.locator("#f-aov").fill("0");

      const revenueRow = page.locator("#finance-results .metric").filter({ hasText: "Расчётная выручка" });
      const revenue = await revenueRow.locator("strong").innerText();
      assert.match(revenue, /0/, "Явно введённые нули должны дать нулевую выручку, а не сообщение о нехватке данных.");

      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("bigo_workbench_alpha_v4")));
      assert.equal(saved.financeProvided.leads, true);
      assert.equal(saved.financeProvided.conversionPct, true);
      assert.equal(saved.financeProvided.averageOrderValue, true);
      assert.equal(saved.finance.leads, 0);
    });
  });

  test("JSON-экспорт сохраняет схему v4 и признаки явно введённых нулей", async () => {
    await withPage(async page => {
      await page.locator('button[data-tab="finance"]').click();
      await page.locator("#f-leads").fill("0");
      await page.locator("#f-conv").fill("0");
      await page.locator("#f-aov").fill("0");

      const downloadPromise = page.waitForEvent("download");
      await page.locator("#export-json").click();
      const download = await downloadPromise;
      assert.equal(download.suggestedFilename(), "bigo-backup-v4.json");

      const stream = await download.createReadStream();
      assert.ok(stream, "Поток скачивания резервной копии должен быть доступен.");
      const chunks = [];
      for await (const chunk of stream) chunks.push(chunk);
      const backup = JSON.parse(Buffer.concat(chunks).toString("utf8"));

      assert.equal(backup.schemaVersion, 4);
      assert.equal(backup.data.schemaVersion, 4);
      assert.equal(backup.data.finance.leads, 0);
      assert.equal(backup.data.financeProvided.leads, true);
      assert.equal(backup.data.financeProvided.conversionPct, true);
      assert.equal(backup.data.financeProvided.averageOrderValue, true);
    });
  });

  test("Финансовые данные переживают перезагрузку страницы", async () => {
    await withPage(async page => {
      await page.locator('button[data-tab="finance"]').click();
      await page.locator("#f-leads").fill("12");
      await page.locator("#f-conv").fill("50");
      await page.locator("#f-aov").fill("25");

      await page.reload({ waitUntil: "load" });
      await page.locator('button[data-tab="finance"]').click();

      assert.equal(await page.locator("#f-leads").inputValue(), "12");
      assert.equal(await page.locator("#f-conv").inputValue(), "50");
      assert.equal(await page.locator("#f-aov").inputValue(), "25");
      const revenueRow = page.locator("#finance-results .metric").filter({ hasText: "Расчётная выручка" });
      assert.match(await revenueRow.locator("strong").innerText(), /150/);
    });
  });

  test("Импорт схемы v3 мигрирует старые нули как неопределённые", async () => {
    const legacy = {
      schemaVersion: 3,
      exportedAt: "2026-01-01T00:00:00.000Z",
      data: {
        schemaVersion: 3,
        diagnostic: Array.from({ length: 9 }, () => ({
          score: "",
          applicability: "Применима",
          evidence: "D — неизвестно",
          note: "",
          source: ""
        })),
        finance: {
          ...core.DEFAULT_FINANCE,
          leads: 0,
          conversionPct: 0,
          averageOrderValue: 0,
          periodMonths: 1
        },
        priorities: [],
        initiatives: [],
        decisions: []
      }
    };
    assert.equal(core.validateImportPayload(legacy).valid, true, "Тестовый legacy-файл должен соответствовать контракту v3.");

    await withPage(async page => {
      const dialogs = [];
      page.on("dialog", async dialog => {
        dialogs.push({ type: dialog.type(), message: dialog.message() });
        await dialog.accept();
      });

      await page.locator("#import-file").setInputFiles({
        name: "legacy-v3.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(legacy))
      });

      await page.waitForFunction(() => {
        const raw = localStorage.getItem("bigo_workbench_alpha_v4");
        if (!raw) return false;
        const saved = JSON.parse(raw);
        return saved.schemaVersion === 4 && saved.financeProvided.leads === false;
      });

      assert.ok(dialogs.some(item => item.message.includes("Проверка структуры пройдена")));
      assert.ok(dialogs.some(item => item.message.includes("Импорт завершён")));
      await page.locator('button[data-tab="finance"]').click();
      assert.equal(await page.locator("#f-leads").inputValue(), "");
      assert.match(await page.locator("#finance-results").innerText(), /недостаточно данных/i);
    });
  });

  test("Некорректный JSON не заменяет текущее локальное состояние", async () => {
    await withPage(async page => {
      await page.locator('button[data-tab="finance"]').click();
      await page.locator("#f-leads").fill("100");
      const before = await page.evaluate(() => localStorage.getItem("bigo_workbench_alpha_v4"));

      const dialogPromise = page.waitForEvent("dialog");
      await page.locator("#import-file").setInputFiles({
        name: "invalid.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify({ schemaVersion: 4, data: null }))
      });
      const dialog = await dialogPromise;
      assert.equal(dialog.type(), "alert");
      assert.match(dialog.message(), /Не удалось импортировать JSON/);
      await dialog.accept();

      const after = await page.evaluate(() => localStorage.getItem("bigo_workbench_alpha_v4"));
      assert.equal(after, before, "При отклонённом импорте существующая запись должна остаться неизменной.");
      assert.equal(await page.locator("#f-leads").inputValue(), "100");
    });
  });

  test("Повреждённое локальное хранилище сохраняется в recovery backup и показывает предупреждение", async () => {
    await withPage(async page => {
      const warning = await page.locator('main > .notice[role="alert"]').innerText();
      assert.match(warning, /Не удалось прочитать локальную запись/);
      const backup = await page.evaluate(() => localStorage.getItem("bigo_workbench_recovery_backup_bigo_workbench_alpha_v4"));
      assert.equal(backup, "{broken-json");
    }, async context => {
      await context.addInitScript(() => {
        localStorage.setItem("bigo_workbench_alpha_v4", "{broken-json");
      });
    });
  });

  test("Навигация по вкладкам работает с клавиатуры и сохраняет ARIA-состояние", async () => {
    await withPage(async page => {
      const overview = page.locator("#tab-overview");
      const diagnostic = page.locator("#tab-diagnostic");
      const finance = page.locator("#tab-finance");
      const decisions = page.locator("#tab-decisions");
      const initiatives = page.locator("#tab-initiatives");

      await overview.focus();
      await page.keyboard.press("ArrowRight");
      assert.equal(await diagnostic.getAttribute("aria-selected"), "true");
      assert.equal(await diagnostic.getAttribute("tabindex"), "0");
      assert.equal(await page.locator("#diagnostic").getAttribute("aria-labelledby"), "tab-diagnostic");

      await page.keyboard.press("End");
      assert.equal(await decisions.getAttribute("aria-selected"), "true");
      await page.keyboard.press("ArrowLeft");
      assert.equal(await initiatives.getAttribute("aria-selected"), "true");

      await finance.focus();
      await page.keyboard.press("Enter");
      assert.equal(await finance.getAttribute("aria-selected"), "true");
      assert.equal(await page.locator("#finance").getAttribute("role"), "tabpanel");
    });
  });

  test("Резервная копия полностью восстанавливает финансовое состояние", async () => {
    await withPage(async page => {
      await page.locator('button[data-tab="finance"]').click();
      await page.locator("#f-leads").fill("12");
      await page.locator("#f-conv").fill("50");
      await page.locator("#f-aov").fill("25");

      const downloadPromise = page.waitForEvent("download");
      await page.locator("#export-json").click();
      const download = await downloadPromise;
      const stream = await download.createReadStream();
      const chunks = [];
      for await (const chunk of stream) chunks.push(chunk);
      const backupText = Buffer.concat(chunks).toString("utf8");
      const backup = JSON.parse(backupText);
      assert.equal(backup.data.finance.leads, 12);

      await page.locator("#f-leads").fill("99");
      const dialogs = [];
      page.on("dialog", async dialog => {
        dialogs.push({ type: dialog.type(), message: dialog.message() });
        await dialog.accept();
      });
      await page.locator("#import-file").setInputFiles({
        name: "roundtrip-backup.json",
        mimeType: "application/json",
        buffer: Buffer.from(backupText)
      });

      await page.waitForFunction(() => {
        const raw = localStorage.getItem("bigo_workbench_alpha_v4");
        return raw && JSON.parse(raw).finance.leads === 12;
      });
      await page.locator('button[data-tab="finance"]').click();
      assert.equal(await page.locator("#f-leads").inputValue(), "12");
      assert.equal(await page.locator("#f-conv").inputValue(), "50");
      assert.equal(await page.locator("#f-aov").inputValue(), "25");
      assert.ok(dialogs.some(item => item.message.includes("Проверка структуры пройдена")));
      assert.ok(dialogs.some(item => item.message.includes("Импорт завершён")));
    });
  });

  test("Интерфейс проходит автоматическую проверку WCAG 2.2 AA", async () => {
    const axePath = require.resolve("axe-core");
    await withPage(async page => {
      await page.addScriptTag({ path: axePath });
      const tags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

      const scan = async view => {
        const violations = await page.evaluate(async selectedTags => {
          const result = await window.axe.run(document, {
            runOnly: { type: "tag", values: selectedTags }
          });
          return result.violations.map(violation => ({
            id: violation.id,
            impact: violation.impact,
            help: violation.help,
            nodes: violation.nodes.map(node => ({
              target: node.target,
              summary: node.failureSummary
            }))
          }));
        }, tags);
        assert.deepEqual(violations, [], "Нарушения доступности в разделе " + view + ": " + JSON.stringify(violations, null, 2));
      };

      const sections = [
        ["diagnostic", "Диагностика"],
        ["finance", "Экономика"],
        ["opportunities", "Возможности"],
        ["initiatives", "Инициативы и выгоды"],
        ["decisions", "Журнал решений"]
      ];
      await scan("Обзор");
      for (const [tab, label] of sections) {
        await page.locator('button[data-tab="' + tab + '"]').click();
        await scan(label);
      }
    });
  });


  test("Мобильная ширина 360/320 px не создаёт горизонтальную прокрутку страницы", async () => {
    await withPage(async page => {
      const checkLayout = async (section, width) => {
        const dimensions = await page.evaluate(() => ({
          viewport: document.documentElement.clientWidth,
          document: document.documentElement.scrollWidth,
          body: document.body.scrollWidth
        }));
        assert.ok(
          dimensions.document <= dimensions.viewport + 1,
          "Горизонтальное переполнение в разделе " + section + " при ширине " + width + " px: " + JSON.stringify(dimensions)
        );
      };

      const sections = [
        ["overview", "Обзор"],
        ["diagnostic", "Диагностика"],
        ["finance", "Экономика"],
        ["opportunities", "Возможности"],
        ["initiatives", "Инициативы"],
        ["decisions", "Журнал решений"]
      ];
      for (const width of [360, 320]) {
        await page.setViewportSize({ width, height: 800 });
        for (const [tab, label] of sections) {
          await page.locator('button[data-tab="' + tab + '"]').click();
          await checkLayout(label, width);
        }

        await page.locator('button[data-tab="finance"]').click();
        const financeWidth = await page.locator("#f-leads").evaluate(el => el.getBoundingClientRect().width);
        assert.ok(financeWidth > 0 && financeWidth < width, "Финансовые поля должны адаптироваться к ширине " + width + " px.");
      }
    }, null, { width: 360, height: 800 });
  });

  test("Зашифрованная копия не раскрывает данные и полностью восстанавливается", async () => {
    await withPage(async page => {
      await page.locator('button[data-tab="finance"]').click();
      await page.locator("#f-leads").fill("12");
      await page.locator("#f-conv").fill("50");
      await page.locator("#f-aov").fill("25");

      const downloadPromise = page.waitForEvent("download");
      await page.locator("#export-encrypted-json").click();
      await page.locator("#backup-passphrase").fill("BI&GO-Long-Backup-Phrase-2026!");
      await page.locator("#backup-passphrase-confirm").fill("BI&GO-Long-Backup-Phrase-2026!");
      await page.locator("#backup-passphrase-submit").click();

      const download = await downloadPromise;
      assert.equal(download.suggestedFilename(), "bigo-encrypted-backup-v1.json");
      const stream = await download.createReadStream();
      const chunks = [];
      for await (const chunk of stream) chunks.push(chunk);
      const encryptedText = Buffer.concat(chunks).toString("utf8");
      const envelope = JSON.parse(encryptedText);

      assert.equal(envelope.format, "bigo-encrypted-backup");
      assert.equal(envelope.encryptionVersion, 1);
      assert.equal(envelope.kdf.iterations, 600000);
      assert.equal(envelope.cipher.name, "AES-GCM");
      assert.equal(envelope.cipher.keyLength, 256);
      assert.equal(envelope.kdf.salt.length, 24);
      assert.equal(envelope.cipher.iv.length, 16);
      assert.equal(encryptedText.includes('"finance"'), false, "Открытые финансовые данные не должны попадать в зашифрованный JSON.");
      assert.equal(encryptedText.includes("BI&GO-Long-Backup-Phrase-2026!"), false, "Пароль не должен попадать в файл.");

      await page.locator("#f-leads").fill("99");
      const dialogs = [];
      page.on("dialog", async dialog => {
        dialogs.push(dialog.message());
        await dialog.accept();
      });
      await page.locator("#import-file").setInputFiles({
        name: "bigo-encrypted-backup-v1.json",
        mimeType: "application/json",
        buffer: Buffer.from(encryptedText)
      });

      await page.locator("#backup-passphrase").fill("BI&GO-Long-Backup-Phrase-2026!");
      await page.locator("#backup-passphrase-submit").click();
      await page.waitForFunction(() => {
        const raw = localStorage.getItem("bigo_workbench_alpha_v4");
        return raw && JSON.parse(raw).finance.leads === 12;
      });

      await page.locator('button[data-tab="finance"]').click();
      assert.equal(await page.locator("#f-leads").inputValue(), "12");
      assert.equal(await page.locator("#f-conv").inputValue(), "50");
      assert.equal(await page.locator("#f-aov").inputValue(), "25");
      assert.ok(dialogs.some(message => message.includes("Проверка структуры пройдена")));
      assert.ok(dialogs.some(message => message.includes("Импорт завершён")));
    });
  });

  test("Неверный пароль и изменение шифротекста не меняют существующее состояние", async () => {
    await withPage(async page => {
      const passphrase = "Correct-Backup-Phrase-2026!";
      await page.locator('button[data-tab="finance"]').click();
      await page.locator("#f-leads").fill("12");

      const downloadPromise = page.waitForEvent("download");
      await page.locator("#export-encrypted-json").click();
      await page.locator("#backup-passphrase").fill(passphrase);
      await page.locator("#backup-passphrase-confirm").fill(passphrase);
      await page.locator("#backup-passphrase-submit").click();
      const download = await downloadPromise;
      const stream = await download.createReadStream();
      const chunks = [];
      for await (const chunk of stream) chunks.push(chunk);
      const encryptedText = Buffer.concat(chunks).toString("utf8");
      const envelope = JSON.parse(encryptedText);

      assert.equal(envelope.format, "bigo-encrypted-backup");
      assert.equal(envelope.kdf.iterations, 600000);
      assert.equal(envelope.cipher.name, "AES-GCM");
      assert.equal(encryptedText.includes(passphrase), false);
      const storedAfterExport = await page.evaluate(() => localStorage.getItem("bigo_workbench_alpha_v4"));
      assert.equal(storedAfterExport.includes(passphrase), false, "Пароль не должен сохраняться в локальном состоянии.");
      assert.equal(await page.locator("#backup-passphrase").inputValue(), "", "Поле пароля должно очищаться после экспорта.");

      await page.locator("#f-leads").fill("77");
      const before = await page.evaluate(() => localStorage.getItem("bigo_workbench_alpha_v4"));

      const tampered = { ...envelope };
      const originalCiphertext = tampered.ciphertext;
      tampered.ciphertext = (originalCiphertext[0] === "A" ? "B" : "A") + originalCiphertext.slice(1);
      const tamperAlertPromise = page.waitForEvent("dialog");
      await page.locator("#import-file").setInputFiles({
        name: "tampered-backup.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(tampered))
      });
      await page.locator("#backup-passphrase").fill(passphrase);
      await page.locator("#backup-passphrase-submit").click();
      const tamperAlert = await tamperAlertPromise;
      assert.equal(tamperAlert.type(), "alert");
      assert.match(tamperAlert.message(), /Не удалось расшифровать копию/);
      await tamperAlert.accept();

      const afterTamper = await page.evaluate(() => localStorage.getItem("bigo_workbench_alpha_v4"));
      assert.equal(afterTamper, before, "Изменённый шифротекст не должен менять существующие данные.");

      const wrongPasswordAlertPromise = page.waitForEvent("dialog");
      await page.locator("#import-file").setInputFiles({
        name: "wrong-passphrase.json",
        mimeType: "application/json",
        buffer: Buffer.from(encryptedText)
      });
      await page.locator("#backup-passphrase").fill("Wrong-Backup-Phrase-2026!");
      await page.locator("#backup-passphrase-submit").click();
      const wrongPasswordAlert = await wrongPasswordAlertPromise;
      assert.equal(wrongPasswordAlert.type(), "alert");
      assert.match(wrongPasswordAlert.message(), /Не удалось расшифровать копию/);
      await wrongPasswordAlert.accept();

      const afterWrongPassword = await page.evaluate(() => localStorage.getItem("bigo_workbench_alpha_v4"));
      assert.equal(afterWrongPassword, before, "Неверный пароль не должен менять данные пользователя.");
      assert.equal(await page.locator("#f-leads").inputValue(), "77");
    });
  });


  test("Импортированный HTML-текст отображается как текст, а не исполняется", async () => {
    const payloadText = '"><img data-bigo-xss="1" src="/missing-xss-probe" onerror="document.documentElement.dataset.bigoXss=\'triggered\'">';
    const financeProvided = Object.fromEntries(core.FINANCE_INPUT_KEYS.map(key => [key, false]));
    const maliciousBackup = {
      schemaVersion: 4,
      data: {
        schemaVersion: 4,
        diagnostic: Array.from({ length: 9 }, () => ({
          score: "",
          applicability: "Применима",
          evidence: "D — неизвестно",
          note: payloadText,
          source: payloadText
        })),
        finance: { ...core.DEFAULT_FINANCE },
        financeProvided,
        priorities: [{
          id: "xss-priority",
          name: payloadText,
          owner: payloadText,
          source: payloadText,
          risk: payloadText,
          impact: 5,
          evidence: 5,
          strategicFit: 5,
          feasibility: 5,
          urgency: 5,
          riskGate: "Нет критического риска",
          decision: payloadText
        }],
        initiatives: [{
          id: "xss-initiative",
          name: payloadText,
          owner: payloadText,
          benefitOwner: payloadText,
          goal: payloadText,
          metric: payloadText,
          baseline: "",
          target: "",
          actual: "",
          actualSource: payloadText,
          actualDate: "",
          due: "",
          budget: 0,
          status: "Запланировано",
          benefitStatus: "Planned"
        }],
        decisions: [{
          id: "xss-decision",
          date: "2026-01-01",
          approver: payloadText,
          context: payloadText,
          options: payloadText,
          decision: payloadText,
          evidence: payloadText,
          review: payloadText
        }]
      }
    };
    const validation = core.validateImportPayload(maliciousBackup);
    assert.equal(validation.valid, true, "Тестовая резервная копия должна быть валидной по схеме v4.");

    await withPage(async page => {
      const dialogs = [];
      page.on("dialog", async dialog => {
        dialogs.push({ type: dialog.type(), message: dialog.message() });
        await dialog.accept();
      });

      await page.locator("#import-file").setInputFiles({
        name: "html-escaping-regression.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(maliciousBackup))
      });

      await page.waitForFunction(() => document.getElementById("import-file").value === "", null, { timeout: 5000 });
      const importState = await page.evaluate(() => {
        const raw = localStorage.getItem("bigo_workbench_alpha_v4");
        if (!raw) return { exists: false, value: null };
        try {
          const saved = JSON.parse(raw);
          return {
            exists: true,
            priorities: saved.priorities && saved.priorities.length,
            initiatives: saved.initiatives && saved.initiatives.length,
            decisions: saved.decisions && saved.decisions.length
          };
        } catch (error) {
          return { exists: true, parseError: String(error) };
        }
      });

      assert.ok(
        dialogs.some(item => item.message.includes("Проверка структуры пройдена")),
        "Импорт не дошёл до подтверждения: " + JSON.stringify({ dialogs, importState })
      );
      assert.ok(
        dialogs.some(item => item.message.includes("Импорт завершён")),
        "Импорт не завершился успешно: " + JSON.stringify({ dialogs, importState })
      );
      assert.deepEqual(
        importState,
        { exists: true, priorities: 1, initiatives: 1, decisions: 1 },
        "Импорт не сохранил ожидаемые записи: " + JSON.stringify({ dialogs, importState })
      );
      await page.waitForTimeout(150);

      const rendered = await Promise.all([
        page.locator("#diagnostic-list").evaluate(el => el.textContent || ""),
        page.locator("#priority-table").evaluate(el => el.textContent || ""),
        page.locator("#initiative-table").evaluate(el => el.textContent || ""),
        page.locator("#decision-table").evaluate(el => el.textContent || "")
      ]);
      for (const output of rendered) {
        assert.ok(output.includes(payloadText), "Импортированное значение должно отображаться как обычный текст.");
      }

      assert.equal(await page.locator('[data-bigo-xss]').count(), 0, "HTML из импорта не должен создавать DOM-элементы.");
      assert.equal(
        await page.evaluate(() => document.documentElement.dataset.bigoXss || ""),
        "",
        "Обработчик события из импортированного HTML не должен исполняться."
      );
    });
  });

}
