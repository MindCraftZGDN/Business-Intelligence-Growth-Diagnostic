(function (root, factory) {
  "use strict";
  const api = factory(root);
  if (typeof module === "object" && module && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.BigoVaultIDB = api;
  }
})(typeof globalThis === "object" ? globalThis : this, function (root) {
  "use strict";

  const DATABASE_NAME = "bigo-workbench-v5";
  const DATABASE_VERSION = 1;
  const VAULT_STORE = "vault";
  const CONTROL_STORE = "control";
  const ACTIVE_SLOT = "active";
  const STAGING_SLOT = "staging";
  const MIGRATION_KEY = "migration";
  const CLEANUP_PENDING = "cleanupPending";

  class VaultConflictError extends Error {
    constructor(message) {
      super(message || "Локальное хранилище изменилось в другой вкладке. Обновите данные перед записью.");
      this.name = "VaultConflictError";
    }
  }

  class VaultStorageError extends Error {
    constructor(message, cause) {
      super(message || "Не удалось выполнить операцию IndexedDB.");
      this.name = "VaultStorageError";
      if (cause !== undefined) this.cause = cause;
    }
  }

  function fail(message) {
    throw new Error(message);
  }

  function isPlainObject(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  }

  function isNodeRuntime() {
    return typeof process === "object" &&
      !!process.versions && typeof process.versions.node === "string";
  }

  function getIndexedDB() {
    if (!isNodeRuntime() && (!root || root.isSecureContext !== true)) {
      fail("Защищённое хранилище доступно только в безопасном browser context.");
    }
    if (!root || !root.indexedDB || typeof root.indexedDB.open !== "function") {
      fail("IndexedDB недоступен в этом окружении.");
    }
    return root.indexedDB;
  }

  function getCryptoApi() {
    const api = root && root.BigoVaultCrypto;
    if (!api || typeof api.validateEnvelope !== "function") {
      fail("Не загружен модуль BigoVaultCrypto; adapter не принимает непроверенные записи.");
    }
    return api;
  }

  function validateEnvelope(envelope) {
    if (!isPlainObject(envelope)) {
      fail("В IndexedDB допускается только encrypted vault envelope.");
    }
    getCryptoApi().validateEnvelope(envelope);
    return envelope;
  }

  function validateDatabaseName(name) {
    if (typeof name !== "string" || name.length < 1 || name.length > 120 ||
        !/^[A-Za-z0-9._-]+$/.test(name)) {
      fail("Имя IndexedDB должно содержать от 1 до 120 безопасных символов.");
    }
    return name;
  }

  function validateToken(token) {
    if (typeof token !== "string" || token.length < 16 || token.length > 128 ||
        !/^[A-Za-z0-9._-]+$/.test(token)) {
      fail("Migration token должен содержать 16–128 безопасных символов.");
    }
    return token;
  }

  function validateExpected(expected) {
    if (!isPlainObject(expected) ||
        !Number.isSafeInteger(expected.revision) ||
        expected.revision < 0) {
      fail("Ожидаемая revision должна быть неотрицательным целым числом.");
    }
    if (expected.revision === 0) {
      if (expected.vaultId !== null) {
        fail("Для пустого vault ожидается vaultId=null и revision=0.");
      }
    } else if (typeof expected.vaultId !== "string" || !expected.vaultId) {
      fail("Для существующего vault требуется vaultId и положительная revision.");
    }
    return expected;
  }

  function envelopeMatchesExpected(envelope, expected) {
    if (!envelope) return expected.revision === 0 && expected.vaultId === null;
    return envelope.revision === expected.revision && envelope.vaultId === expected.vaultId;
  }

  function conflict(message) {
    return new VaultConflictError(message);
  }

  function newRequestPromise(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new VaultStorageError("IndexedDB request завершился ошибкой."));
    });
  }

  function openDatabase(name = DATABASE_NAME) {
    validateDatabaseName(name);
    const indexedDB = getIndexedDB();

    return new Promise((resolve, reject) => {
      let settled = false;
      let request;
      try {
        request = indexedDB.open(name, DATABASE_VERSION);
      } catch (error) {
        reject(new VaultStorageError("Не удалось открыть IndexedDB.", error));
        return;
      }

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(VAULT_STORE)) {
          db.createObjectStore(VAULT_STORE, { keyPath: "slot" });
        }
        if (!db.objectStoreNames.contains(CONTROL_STORE)) {
          db.createObjectStore(CONTROL_STORE, { keyPath: "key" });
        }
      };

      request.onblocked = () => {
        if (!settled) {
          settled = true;
          reject(new VaultStorageError("Открытие IndexedDB заблокировано другой вкладкой. Закройте старую версию Workbench и повторите попытку."));
        }
      };

      request.onerror = () => {
        if (!settled) {
          settled = true;
          reject(new VaultStorageError("Не удалось открыть IndexedDB.", request.error));
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        if (settled) {
          db.close();
          return;
        }
        settled = true;
        db.onversionchange = () => {
          db.close();
        };
        resolve(db);
      };
    });
  }

  function closeDatabase(db) {
    if (db && typeof db.close === "function") db.close();
  }

  function deleteDatabase(name = DATABASE_NAME) {
    validateDatabaseName(name);
    const indexedDB = getIndexedDB();
    return new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => resolve(true);
      request.onerror = () => reject(new VaultStorageError("Не удалось удалить тестовую IndexedDB.", request.error));
      request.onblocked = () => reject(new VaultStorageError("Удаление IndexedDB заблокировано открытой вкладкой."));
    });
  }

  function readActiveInternal(db, allowCleanupPending, expected) {
    return new Promise((resolve, reject) => {
      let result = null;
      let failure = null;
      let tx;
      let activeLoaded = false;
      let markerLoaded = false;
      let activeRecord = null;
      let markerRecord = null;
      let processed = false;

      try {
        tx = db.transaction([VAULT_STORE, CONTROL_STORE], "readonly");
        const activeRequest = tx.objectStore(VAULT_STORE).get(ACTIVE_SLOT);
        const markerRequest = tx.objectStore(CONTROL_STORE).get(MIGRATION_KEY);

        const evaluateRead = () => {
          if (processed || !activeLoaded || !markerLoaded) return;
          processed = true;

          const envelope = activeRecord ? activeRecord.envelope : null;
          if (activeRecord && (!isPlainObject(activeRecord) || activeRecord.slot !== ACTIVE_SLOT)) {
            failure = new VaultStorageError("Структура активной записи IndexedDB повреждена.");
            try { tx.abort(); } catch (error) {}
            return;
          }

          if (markerRecord) {
            if (!allowCleanupPending) {
              failure = new VaultStorageError("Vault заблокирован до завершения очистки plaintext-legacy данных.");
              try { tx.abort(); } catch (error) {}
              return;
            }
            if (markerRecord.stage !== CLEANUP_PENDING ||
                !envelopeMatchesExpected(envelope, expected) ||
                markerRecord.vaultId !== expected.vaultId ||
                markerRecord.revision !== expected.revision) {
              failure = conflict("Active vault и migration cleanup marker не совпадают.");
              try { tx.abort(); } catch (error) {}
              return;
            }
          } else if (allowCleanupPending) {
            failure = conflict("Migration cleanup marker отсутствует; verification path неприменим.");
            try { tx.abort(); } catch (error) {}
            return;
          }

          if (!envelope) {
            result = null;
            return;
          }

          try {
            result = validateEnvelope(envelope);
          } catch (error) {
            failure = new VaultStorageError("Активная запись IndexedDB не является корректным encrypted envelope.", error);
            try { tx.abort(); } catch (abortError) {}
          }
        };

        activeRequest.onsuccess = () => {
          activeRecord = activeRequest.result || null;
          activeLoaded = true;
          evaluateRead();
        };
        markerRequest.onsuccess = () => {
          markerRecord = markerRequest.result || null;
          markerLoaded = true;
          evaluateRead();
        };
        activeRequest.onerror = () => {
          failure = new VaultStorageError("Не удалось прочитать активную запись IndexedDB.", activeRequest.error);
        };
        markerRequest.onerror = () => {
          failure = new VaultStorageError("Не удалось прочитать migration marker.", markerRequest.error);
        };

        tx.oncomplete = () => resolve(result);
        tx.onabort = () => reject(failure || new VaultStorageError("Чтение active vault было отменено.", tx.error));
        tx.onerror = () => {};
      } catch (error) {
        reject(new VaultStorageError("Не удалось открыть read transaction IndexedDB.", error));
      }
    });
  }

  function readActive(db) {
    return readActiveInternal(db, false, null);
  }

  function readActiveForMigrationVerification(db, expected) {
    validateExpected(expected);
    if (expected.revision < 1) {
      fail("Migration verification требует уже созданную active revision.");
    }
    return readActiveInternal(db, true, expected);
  }

  function compareAndSwap(db, expected, nextEnvelope) {
    validateExpected(expected);
    validateEnvelope(nextEnvelope);
    if (nextEnvelope.revision !== expected.revision + 1) {
      fail("Новая encrypted запись должна иметь revision на единицу больше ожидаемой.");
    }
    if (expected.revision > 0 && nextEnvelope.vaultId !== expected.vaultId) {
      fail("Compare-and-swap не может незаметно заменить vaultId; используйте staging promotion.");
    }

    return new Promise((resolve, reject) => {
      let failure = null;
      let tx;
      let activeLoaded = false;
      let stagingLoaded = false;
      let markerLoaded = false;
      let currentRecord = null;
      let stagingRecord = null;
      let markerRecord = null;
      let processed = false;

      try {
        tx = db.transaction([VAULT_STORE, CONTROL_STORE], "readwrite");
        const vaultStore = tx.objectStore(VAULT_STORE);
        const activeRequest = vaultStore.get(ACTIVE_SLOT);
        const stagingRequest = vaultStore.get(STAGING_SLOT);
        const markerRequest = tx.objectStore(CONTROL_STORE).get(MIGRATION_KEY);

        const commitIfCurrent = () => {
          if (processed || !activeLoaded || !stagingLoaded || !markerLoaded) return;
          processed = true;

          if (markerRecord) {
            failure = new VaultStorageError("Запись заблокирована до завершения очистки plaintext-legacy данных.");
            try { tx.abort(); } catch (error) {}
            return;
          }
          if (stagingRecord) {
            failure = new VaultStorageError("Запись заблокирована незавершённой staging migration.");
            try { tx.abort(); } catch (error) {}
            return;
          }

          const current = currentRecord ? currentRecord.envelope : null;
          if (!envelopeMatchesExpected(current, expected)) {
            failure = conflict("Revision или vaultId изменились в другой вкладке; запись отклонена без перезаписи.");
            try { tx.abort(); } catch (error) {}
            return;
          }
          try {
            vaultStore.put({ slot: ACTIVE_SLOT, envelope: nextEnvelope });
          } catch (error) {
            failure = new VaultStorageError("Не удалось поставить encrypted envelope в очередь IndexedDB.", error);
            try { tx.abort(); } catch (abortError) {}
          }
        };

        activeRequest.onsuccess = () => {
          currentRecord = activeRequest.result || null;
          activeLoaded = true;
          commitIfCurrent();
        };
        stagingRequest.onsuccess = () => {
          stagingRecord = stagingRequest.result || null;
          stagingLoaded = true;
          commitIfCurrent();
        };
        markerRequest.onsuccess = () => {
          markerRecord = markerRequest.result || null;
          markerLoaded = true;
          commitIfCurrent();
        };
        activeRequest.onerror = () => {
          failure = new VaultStorageError("Не удалось проверить текущую revision IndexedDB.", activeRequest.error);
        };
        stagingRequest.onerror = () => {
          failure = new VaultStorageError("Не удалось проверить staging перед записью.", stagingRequest.error);
        };
        markerRequest.onerror = () => {
          failure = new VaultStorageError("Не удалось проверить migration marker перед записью.", markerRequest.error);
        };

        tx.oncomplete = () => resolve(Object.freeze({
          vaultId: nextEnvelope.vaultId,
          revision: nextEnvelope.revision
        }));
        tx.onabort = () => reject(failure || new VaultStorageError("Запись IndexedDB была отменена.", tx.error));
        tx.onerror = () => {};
      } catch (error) {
        reject(new VaultStorageError("Не удалось начать compare-and-swap transaction.", error));
      }
    });
  }

  function writeStaging(db, token, envelope) {
    validateToken(token);
    validateEnvelope(envelope);

    return new Promise((resolve, reject) => {
      let failure = null;
      let tx;
      let stagingLoaded = false;
      let markerLoaded = false;
      let currentStaging = null;
      let markerRecord = null;
      let processed = false;

      try {
        tx = db.transaction([VAULT_STORE, CONTROL_STORE], "readwrite");
        const vaultStore = tx.objectStore(VAULT_STORE);
        const stagingRequest = vaultStore.get(STAGING_SLOT);
        const markerRequest = tx.objectStore(CONTROL_STORE).get(MIGRATION_KEY);

        const writeIfAllowed = () => {
          if (processed || !stagingLoaded || !markerLoaded) return;
          processed = true;

          if (markerRecord) {
            failure = new VaultStorageError("Нельзя создавать staging запись, пока предыдущая миграция не завершила plaintext cleanup.");
            try { tx.abort(); } catch (error) {}
            return;
          }
          if (currentStaging && currentStaging.token !== token) {
            failure = conflict("В IndexedDB уже существует staging запись другого migration token.");
            try { tx.abort(); } catch (error) {}
            return;
          }
          if (currentStaging && JSON.stringify(currentStaging.envelope) !== JSON.stringify(envelope)) {
            failure = conflict("Нельзя заменить содержимое существующего staging token.");
            try { tx.abort(); } catch (error) {}
            return;
          }
          try {
            vaultStore.put({ slot: STAGING_SLOT, token, envelope });
          } catch (error) {
            failure = new VaultStorageError("Не удалось записать staging envelope.", error);
            try { tx.abort(); } catch (abortError) {}
          }
        };

        stagingRequest.onsuccess = () => {
          currentStaging = stagingRequest.result || null;
          stagingLoaded = true;
          writeIfAllowed();
        };
        markerRequest.onsuccess = () => {
          markerRecord = markerRequest.result || null;
          markerLoaded = true;
          writeIfAllowed();
        };
        stagingRequest.onerror = () => {
          failure = new VaultStorageError("Не удалось прочитать staging запись.", stagingRequest.error);
        };
        markerRequest.onerror = () => {
          failure = new VaultStorageError("Не удалось проверить migration marker перед staging write.", markerRequest.error);
        };

        tx.oncomplete = () => resolve(Object.freeze({
          vaultId: envelope.vaultId,
          revision: envelope.revision,
          token
        }));
        tx.onabort = () => reject(failure || new VaultStorageError("Запись staging была отменена.", tx.error));
        tx.onerror = () => {};
      } catch (error) {
        reject(new VaultStorageError("Не удалось начать staging transaction.", error));
      }
    });
  }

  function readStagingRecord(db) {
    return new Promise((resolve, reject) => {
      let result = null;
      let failure = null;
      let tx;
      try {
        tx = db.transaction([VAULT_STORE], "readonly");
        const request = tx.objectStore(VAULT_STORE).get(STAGING_SLOT);
        request.onsuccess = () => {
          const record = request.result || null;
          if (!record) {
            result = null;
            return;
          }
          try {
            if (!isPlainObject(record) || record.slot !== STAGING_SLOT) {
              fail("Структура staging record повреждена.");
            }
            validateToken(record.token);
            result = Object.freeze({
              token: record.token,
              envelope: validateEnvelope(record.envelope)
            });
          } catch (error) {
            failure = new VaultStorageError("Staging record не прошёл проверку структуры.", error);
            try { tx.abort(); } catch (abortError) {}
          }
        };
        request.onerror = () => {
          failure = new VaultStorageError("Не удалось прочитать staging record.", request.error);
        };
        tx.oncomplete = () => resolve(result);
        tx.onabort = () => reject(failure || new VaultStorageError("Чтение staging было отменено.", tx.error));
        tx.onerror = () => {};
      } catch (error) {
        reject(new VaultStorageError("Не удалось начать staging read transaction.", error));
      }
    });
  }

  async function readStaging(db, token) {
    validateToken(token);
    const record = await readStagingRecord(db);
    if (!record) return null;
    if (record.token !== token) {
      throw conflict("Staging token не совпадает.");
    }
    return record.envelope;
  }

  function deleteStaging(db, token) {
    validateToken(token);
    return new Promise((resolve, reject) => {
      let result = false;
      let failure = null;
      let tx;
      try {
        tx = db.transaction([VAULT_STORE], "readwrite");
        const store = tx.objectStore(VAULT_STORE);
        const request = store.get(STAGING_SLOT);
        request.onsuccess = () => {
          const record = request.result || null;
          if (!record) {
            result = false;
            return;
          }
          if (record.token !== token) {
            failure = conflict("Staging token не совпадает; удаление отклонено.");
            try { tx.abort(); } catch (error) {}
            return;
          }
          store.delete(STAGING_SLOT);
          result = true;
        };
        request.onerror = () => {
          failure = new VaultStorageError("Не удалось проверить staging перед удалением.", request.error);
        };
        tx.oncomplete = () => resolve(result);
        tx.onabort = () => reject(failure || new VaultStorageError("Удаление staging было отменено.", tx.error));
        tx.onerror = () => {};
      } catch (error) {
        reject(new VaultStorageError("Не удалось начать staging delete transaction.", error));
      }
    });
  }

  function discardStagingIfUnpromoted(db, token) {
    validateToken(token);
    return new Promise((resolve, reject) => {
      let failure = null;
      let tx;
      let activeLoaded = false;
      let stagingLoaded = false;
      let markerLoaded = false;
      let activeRecord = null;
      let stagingRecord = null;
      let markerRecord = null;
      let processed = false;
      let discarded = false;

      try {
        tx = db.transaction([VAULT_STORE, CONTROL_STORE], "readwrite");
        const vaultStore = tx.objectStore(VAULT_STORE);
        const activeRequest = vaultStore.get(ACTIVE_SLOT);
        const stagingRequest = vaultStore.get(STAGING_SLOT);
        const markerRequest = tx.objectStore(CONTROL_STORE).get(MIGRATION_KEY);

        const discardIfStillUnpromoted = () => {
          if (processed || !activeLoaded || !stagingLoaded || !markerLoaded) return;
          processed = true;

          if (markerRecord) {
            failure = conflict("Cleanup marker уже существует; staging мог быть частью завершённой promotion.");
            try { tx.abort(); } catch (error) {}
            return;
          }
          if (activeRecord) {
            failure = conflict("Active vault уже существует; staging нельзя удалять как abandoned.");
            try { tx.abort(); } catch (error) {}
            return;
          }
          if (!stagingRecord) {
            discarded = false;
            return;
          }
          if (!isPlainObject(stagingRecord) ||
              stagingRecord.slot !== STAGING_SLOT ||
              stagingRecord.token !== token) {
            failure = conflict("Staging token/record изменился; удаление отклонено.");
            try { tx.abort(); } catch (error) {}
            return;
          }
          try {
            vaultStore.delete(STAGING_SLOT);
            discarded = true;
          } catch (error) {
            failure = new VaultStorageError("Не удалось удалить abandoned staging.", error);
            try { tx.abort(); } catch (abortError) {}
          }
        };

        activeRequest.onsuccess = () => {
          activeRecord = activeRequest.result || null;
          activeLoaded = true;
          discardIfStillUnpromoted();
        };
        stagingRequest.onsuccess = () => {
          stagingRecord = stagingRequest.result || null;
          stagingLoaded = true;
          discardIfStillUnpromoted();
        };
        markerRequest.onsuccess = () => {
          markerRecord = markerRequest.result || null;
          markerLoaded = true;
          discardIfStillUnpromoted();
        };

        activeRequest.onerror = () => {
          failure = new VaultStorageError("Не удалось проверить active vault перед удалением staging.", activeRequest.error);
        };
        stagingRequest.onerror = () => {
          failure = new VaultStorageError("Не удалось проверить staging перед удалением.", stagingRequest.error);
        };
        markerRequest.onerror = () => {
          failure = new VaultStorageError("Не удалось проверить migration marker перед удалением staging.", markerRequest.error);
        };

        tx.oncomplete = () => resolve(discarded);
        tx.onabort = () => reject(failure || new VaultStorageError("Удаление abandoned staging было отменено.", tx.error));
        tx.onerror = () => {};
      } catch (error) {
        reject(new VaultStorageError("Не удалось начать atomic abandoned-staging transaction.", error));
      }
    });
  }

  function promoteStaging(db, options) {
    if (!isPlainObject(options)) fail("Параметры staging promotion некорректны.");
    validateToken(options.token);
    validateExpected({
      vaultId: options.expectedVaultId,
      revision: options.expectedRevision
    });
    if (!options.cleanupManifest) {
      fail("Для staging promotion обязателен зашифрованный cleanup manifest.");
    }
    validateEnvelope(options.cleanupManifest);
    if (options.cleanupManifest.revision !== 2) {
      fail("Cleanup manifest должен иметь envelope revision 2.");
    }

    return new Promise((resolve, reject) => {
      let failure = null;
      let tx;
      let activeLoaded = false;
      let stagingLoaded = false;
      let markerLoaded = false;
      let currentRecord = null;
      let stagingRecord = null;
      let markerRecord = null;
      let processed = false;
      let result = null;

      try {
        tx = db.transaction([VAULT_STORE, CONTROL_STORE], "readwrite");
        const vaultStore = tx.objectStore(VAULT_STORE);
        const controlStore = tx.objectStore(CONTROL_STORE);

        const activeRequest = vaultStore.get(ACTIVE_SLOT);
        const stagingRequest = vaultStore.get(STAGING_SLOT);
        const markerRequest = controlStore.get(MIGRATION_KEY);

        const commitPromotion = () => {
          if (processed || !activeLoaded || !stagingLoaded || !markerLoaded) return;
          processed = true;

          if (markerRecord) {
            failure = new VaultStorageError("Нельзя начать новое staging promotion, пока предыдущая миграция не очистила plaintext keys.");
            try { tx.abort(); } catch (error) {}
            return;
          }

          const currentEnvelope = currentRecord ? currentRecord.envelope : null;
          const expected = {
            vaultId: options.expectedVaultId,
            revision: options.expectedRevision
          };
          if (!envelopeMatchesExpected(currentEnvelope, expected)) {
            failure = conflict("Активная revision изменилась до promotion; staging не был применён.");
            try { tx.abort(); } catch (error) {}
            return;
          }
          if (!stagingRecord || stagingRecord.token !== options.token) {
            failure = conflict("Staging token отсутствует или не совпадает; active vault не изменён.");
            try { tx.abort(); } catch (error) {}
            return;
          }

          let stagedEnvelope;
          try {
            stagedEnvelope = validateEnvelope(stagingRecord.envelope);
          } catch (error) {
            failure = new VaultStorageError("Staging envelope не прошёл криптографическую проверку структуры.", error);
            try { tx.abort(); } catch (abortError) {}
            return;
          }

          if (stagedEnvelope.revision !== 1 ||
              (currentEnvelope && stagedEnvelope.vaultId === currentEnvelope.vaultId)) {
            failure = new VaultStorageError("Staging promotion должен начинать новый vault с revision 1 и новым vaultId.");
            try { tx.abort(); } catch (error) {}
            return;
          }
          if (options.cleanupManifest.vaultId !== stagedEnvelope.vaultId) {
            failure = new VaultStorageError("Cleanup manifest должен быть зашифрован тем же vault key, что и staging envelope.");
            try { tx.abort(); } catch (error) {}
            return;
          }

          try {
            vaultStore.put({ slot: ACTIVE_SLOT, envelope: stagedEnvelope });
            vaultStore.delete(STAGING_SLOT);
            controlStore.put({
              key: MIGRATION_KEY,
              stage: CLEANUP_PENDING,
              vaultId: stagedEnvelope.vaultId,
              revision: stagedEnvelope.revision,
              cleanupManifest: options.cleanupManifest
            });
            result = Object.freeze({
              vaultId: stagedEnvelope.vaultId,
              revision: stagedEnvelope.revision,
              cleanupPending: true
            });
          } catch (error) {
            failure = new VaultStorageError("Не удалось атомарно продвинуть staging vault.", error);
            try { tx.abort(); } catch (abortError) {}
          }
        };

        activeRequest.onsuccess = () => {
          currentRecord = activeRequest.result || null;
          activeLoaded = true;
          commitPromotion();
        };
        stagingRequest.onsuccess = () => {
          stagingRecord = stagingRequest.result || null;
          stagingLoaded = true;
          commitPromotion();
        };
        markerRequest.onsuccess = () => {
          markerRecord = markerRequest.result || null;
          markerLoaded = true;
          commitPromotion();
        };

        activeRequest.onerror = () => {
          failure = new VaultStorageError("Не удалось прочитать active vault перед promotion.", activeRequest.error);
        };
        stagingRequest.onerror = () => {
          failure = new VaultStorageError("Не удалось прочитать staging vault перед promotion.", stagingRequest.error);
        };
        markerRequest.onerror = () => {
          failure = new VaultStorageError("Не удалось проверить предыдущий migration marker.", markerRequest.error);
        };

        tx.oncomplete = () => resolve(result);
        tx.onabort = () => reject(failure || new VaultStorageError("Staging promotion была отменена.", tx.error));
        tx.onerror = () => {};
      } catch (error) {
        reject(new VaultStorageError("Не удалось начать atomic promotion transaction.", error));
      }
    });
  }

  function readMigrationState(db) {
    return new Promise((resolve, reject) => {
      let result = null;
      let tx;
      try {
        tx = db.transaction([CONTROL_STORE], "readonly");
        const request = tx.objectStore(CONTROL_STORE).get(MIGRATION_KEY);
        request.onsuccess = () => {
          const record = request.result || null;
          if (!record) {
            result = null;
            return;
          }
          if (record.key !== MIGRATION_KEY || record.stage !== CLEANUP_PENDING ||
              typeof record.vaultId !== "string" || !Number.isSafeInteger(record.revision) ||
              !record.cleanupManifest) {
            try { tx.abort(); } catch (error) {}
            reject(new VaultStorageError("Migration control marker повреждён или не содержит cleanup manifest."));
            return;
          }
          try {
            validateEnvelope(record.cleanupManifest);
            if (record.cleanupManifest.vaultId !== record.vaultId ||
                record.cleanupManifest.revision !== 2) {
              fail("Cleanup manifest не соответствует активному vault.");
            }
          } catch (error) {
            try { tx.abort(); } catch (abortError) {}
            reject(new VaultStorageError("Encrypted cleanup manifest повреждён или относится к другому vault.", error));
            return;
          }
          result = Object.freeze({
            stage: record.stage,
            vaultId: record.vaultId,
            revision: record.revision,
            cleanupManifest: record.cleanupManifest
          });
        };
        request.onerror = () => reject(new VaultStorageError("Не удалось прочитать migration marker.", request.error));
        tx.oncomplete = () => resolve(result);
        tx.onabort = () => reject(new VaultStorageError("Чтение migration marker было отменено.", tx.error));
        tx.onerror = () => {};
      } catch (error) {
        reject(new VaultStorageError("Не удалось начать control read transaction.", error));
      }
    });
  }

  function clearMigrationState(db, expected) {
    validateExpected(expected);
    if (expected.revision < 1) fail("Очистка migration marker требует положительную active revision.");

    return new Promise((resolve, reject) => {
      let failure = null;
      let tx;
      let activeLoaded = false;
      let markerLoaded = false;
      let activeRecord = null;
      let markerRecord = null;
      let processed = false;
      let deleted = false;

      try {
        tx = db.transaction([VAULT_STORE, CONTROL_STORE], "readwrite");
        const activeRequest = tx.objectStore(VAULT_STORE).get(ACTIVE_SLOT);
        const markerRequest = tx.objectStore(CONTROL_STORE).get(MIGRATION_KEY);
        const controlStore = tx.objectStore(CONTROL_STORE);

        const clearIfMatched = () => {
          if (processed || !activeLoaded || !markerLoaded) return;
          processed = true;

          const activeEnvelope = activeRecord ? activeRecord.envelope : null;
          if (!envelopeMatchesExpected(activeEnvelope, expected) ||
              !markerRecord ||
              markerRecord.stage !== CLEANUP_PENDING ||
              markerRecord.vaultId !== expected.vaultId ||
              markerRecord.revision !== expected.revision ||
              !markerRecord.cleanupManifest ||
              markerRecord.cleanupManifest.vaultId !== expected.vaultId ||
              markerRecord.cleanupManifest.revision !== 2) {
            failure = conflict("Active vault и cleanup marker не совпадают; marker не очищен.");
            try { tx.abort(); } catch (error) {}
            return;
          }

          try {
            validateEnvelope(markerRecord.cleanupManifest);
          } catch (error) {
            failure = new VaultStorageError("Cleanup manifest не прошёл проверку перед удалением marker.", error);
            try { tx.abort(); } catch (abortError) {}
            return;
          }
          controlStore.delete(MIGRATION_KEY);
          deleted = true;
        };

        activeRequest.onsuccess = () => {
          activeRecord = activeRequest.result || null;
          activeLoaded = true;
          clearIfMatched();
        };
        markerRequest.onsuccess = () => {
          markerRecord = markerRequest.result || null;
          markerLoaded = true;
          clearIfMatched();
        };
        activeRequest.onerror = () => {
          failure = new VaultStorageError("Не удалось проверить active vault для cleanup marker.", activeRequest.error);
        };
        markerRequest.onerror = () => {
          failure = new VaultStorageError("Не удалось прочитать cleanup marker.", markerRequest.error);
        };

        tx.oncomplete = () => resolve(deleted);
        tx.onabort = () => reject(failure || new VaultStorageError("Очистка migration marker была отменена.", tx.error));
        tx.onerror = () => {};
      } catch (error) {
        reject(new VaultStorageError("Не удалось начать migration cleanup transaction.", error));
      }
    });
  }

  function inspectDatabase(db) {
    if (!db || typeof db.transaction !== "function" ||
        !db.objectStoreNames ||
        !db.objectStoreNames.contains(VAULT_STORE) ||
        !db.objectStoreNames.contains(CONTROL_STORE)) {
      fail("Передан открытый экземпляр BI&GO v5 IndexedDB с нужными object stores.");
    }
    return db;
  }

  return Object.freeze({
    DATABASE_NAME,
    DATABASE_VERSION,
    VaultConflictError,
    VaultStorageError,
    openDatabase,
    closeDatabase,
    deleteDatabase,
    inspectDatabase,
    readActive,
    readActiveForMigrationVerification,
    compareAndSwap,
    writeStaging,
    readStagingRecord,
    readStaging,
    deleteStaging,
    discardStagingIfUnpromoted,
    promoteStaging,
    readMigrationState,
    clearMigrationState
  });
});
