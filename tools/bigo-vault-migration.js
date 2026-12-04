(function (root, factory) {
  "use strict";
  const api = factory(root);
  if (typeof module === "object" && module && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.BigoVaultMigration = api;
  }
})(typeof globalThis === "object" ? globalThis : this, function (root) {
  "use strict";

  const STORAGE_KEYS = Object.freeze([
    "bigo_workbench_alpha_v4",
    "bigo_workbench_alpha_v3",
    "bigo_workbench_alpha_v2",
    "bigo_workbench_alpha_v1"
  ]);
  const RECOVERY_PREFIX = "bigo_workbench_recovery_backup_";
  const WORKBENCH_PREFIX = "bigo_workbench_";
  const CLEANUP_FORMAT = "bigo-v4-plaintext-cleanup-manifest";
  const CLEANUP_VERSION = 1;
  const DIAGNOSTIC_COUNT = 9;

  class MigrationError extends Error {
    constructor(message, cause) {
      super(message);
      this.name = "MigrationError";
      this.cleanupPending = false;
      this.resumeRequired = false;
      if (cause !== undefined) this.cause = cause;
    }
  }

  class MigrationConflictError extends MigrationError {
    constructor(message) {
      super(message);
      this.name = "MigrationConflictError";
    }
  }

  class MigrationCleanupPendingError extends MigrationError {
    constructor(message, cause) {
      super(message, cause);
      this.name = "MigrationCleanupPendingError";
      this.cleanupPending = true;
      this.resumeRequired = true;
    }
  }

  function fail(message) {
    throw new MigrationError(message);
  }

  function isPlainObject(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  }

  function getDependencies(options) {
    const cryptoApi = options.cryptoApi || (root && root.BigoVaultCrypto);
    const idbApi = options.idbApi || (root && root.BigoVaultIDB);
    if (!cryptoApi ||
        typeof cryptoApi.createVaultContext !== "function" ||
        typeof cryptoApi.seal !== "function" ||
        typeof cryptoApi.open !== "function") {
      fail("Не загружен совместимый BigoVaultCrypto.");
    }
    if (!idbApi ||
        typeof idbApi.readActive !== "function" ||
        typeof idbApi.writeStaging !== "function" ||
        typeof idbApi.readStaging !== "function" ||
        typeof idbApi.readStagingRecord !== "function" ||
        typeof idbApi.promoteStaging !== "function" ||
        typeof idbApi.readActiveForMigrationVerification !== "function" ||
        typeof idbApi.readMigrationState !== "function" ||
        typeof idbApi.clearMigrationState !== "function" ||
        typeof idbApi.discardStagingIfUnpromoted !== "function") {
      fail("Не загружен совместимый BigoVaultIDB.");
    }
    return { cryptoApi, idbApi };
  }

  function validateStorage(storage) {
    if (!storage ||
        !Number.isSafeInteger(storage.length) ||
        typeof storage.getItem !== "function" ||
        typeof storage.key !== "function" ||
        typeof storage.removeItem !== "function") {
      fail("Требуется доступное синхронное Storage API (например, localStorage).");
    }
    return storage;
  }

  function captureLegacyStorage(storage) {
    validateStorage(storage);
    const recoveryKeys = [];
    const unknownWorkbenchKeys = [];

    try {
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (typeof key !== "string" || !key.startsWith(WORKBENCH_PREFIX)) continue;
        if (STORAGE_KEYS.includes(key)) continue;
        if (key.startsWith(RECOVERY_PREFIX)) {
          recoveryKeys.push(key);
        } else {
          unknownWorkbenchKeys.push(key);
        }
      }

      recoveryKeys.sort();
      unknownWorkbenchKeys.sort();

      const entries = STORAGE_KEYS.map(key => ({
        key,
        value: storage.getItem(key)
      }));

      return Object.freeze({
        entries: Object.freeze(entries.map(entry => Object.freeze(entry))),
        recoveryKeys: Object.freeze(recoveryKeys),
        unknownWorkbenchKeys: Object.freeze(unknownWorkbenchKeys)
      });
    } catch (error) {
      throw new MigrationError("Не удалось полностью прочитать локальные legacy keys. Миграция не начата.", error);
    }
  }

  function snapshotsEqual(left, right) {
    if (!left || !right) return false;
    if (left.recoveryKeys.length !== right.recoveryKeys.length ||
        left.unknownWorkbenchKeys.length !== right.unknownWorkbenchKeys.length ||
        left.entries.length !== right.entries.length) {
      return false;
    }
    for (let index = 0; index < left.entries.length; index += 1) {
      const a = left.entries[index];
      const b = right.entries[index];
      if (a.key !== b.key || a.value !== b.value) return false;
    }
    return left.recoveryKeys.every((key, index) => key === right.recoveryKeys[index]) &&
      left.unknownWorkbenchKeys.every((key, index) => key === right.unknownWorkbenchKeys[index]);
  }

  function validateV4State(state) {
    if (!isPlainObject(state) ||
        state.schemaVersion !== 4 ||
        !Array.isArray(state.diagnostic) ||
        state.diagnostic.length !== DIAGNOSTIC_COUNT ||
        !isPlainObject(state.finance) ||
        !isPlainObject(state.financeProvided) ||
        !Array.isArray(state.priorities) ||
        !Array.isArray(state.initiatives) ||
        !Array.isArray(state.decisions)) {
      fail("Переданный state не является нормализованным Workbench v4. Используйте результат текущего loadState()/normalizeState().");
    }
    return state;
  }

  function validateV5State(state) {
    if (!isPlainObject(state) ||
        state.schemaVersion !== 5 ||
        !Array.isArray(state.diagnostic) ||
        state.diagnostic.length !== DIAGNOSTIC_COUNT ||
        !isPlainObject(state.finance) ||
        !isPlainObject(state.financeProvided) ||
        !Array.isArray(state.priorities) ||
        !Array.isArray(state.initiatives) ||
        !Array.isArray(state.decisions)) {
      fail("Расшифрованная миграционная нагрузка не соответствует нормализованной схеме Workbench v5.");
    }
    return state;
  }

  function canonicalJson(value) {
    if (Array.isArray(value)) {
      return "[" + value.map(canonicalJson).join(",") + "]";
    }
    if (value && typeof value === "object") {
      const keys = Object.keys(value).sort();
      return "{" + keys.map(key => JSON.stringify(key) + ":" + canonicalJson(value[key])).join(",") + "}";
    }
    return JSON.stringify(value);
  }

  function comparableNormalizedState(state, parsedSource) {
    const copy = JSON.parse(JSON.stringify(state));
    for (const group of ["priorities", "initiatives", "decisions"]) {
      const rawItems = Array.isArray(parsedSource[group]) ? parsedSource[group] : [];
      const normalizedItems = Array.isArray(copy[group]) ? copy[group] : [];
      for (let index = 0; index < normalizedItems.length; index += 1) {
        const rawItem = rawItems[index];
        if (!rawItem || !rawItem.id) {
          // normalizeState() generates an in-memory ID when legacy input omitted one.
          // The original load and migration re-normalization necessarily get different random IDs.
          normalizedItems[index].id = "__bigo_generated_legacy_id__";
        }
      }
    }
    return copy;
  }


  function validateSourceRaw(sourceRaw) {
    if (typeof sourceRaw !== "string" || sourceRaw.length === 0) {
      fail("Исходный legacy key пуст или не является строкой.");
    }
    let parsed;
    try {
      parsed = JSON.parse(sourceRaw);
    } catch (error) {
      fail("Исходная legacy запись повреждена. Восстановите или экспортируйте её до миграции.");
    }
    if (!isPlainObject(parsed)) {
      fail("Исходная legacy запись должна содержать JSON object.");
    }
    let version = 1;
    if (Object.prototype.hasOwnProperty.call(parsed, "schemaVersion")) {
      if (!Number.isSafeInteger(parsed.schemaVersion) ||
          parsed.schemaVersion < 1 ||
          parsed.schemaVersion > 4) {
        fail("Исходная запись содержит неподдерживаемую или некорректную schemaVersion.");
      }
      version = parsed.schemaVersion;
    }
    return version;
  }

  function selectSource(snapshot) {
    for (const entry of snapshot.entries) {
      if (typeof entry.value === "string" && entry.value.length > 0) {
        return entry;
      }
    }
    return null;
  }

  function validateCleanupManifest(manifest) {
    if (!isPlainObject(manifest) ||
        manifest.format !== CLEANUP_FORMAT ||
        manifest.version !== CLEANUP_VERSION ||
        !STORAGE_KEYS.includes(manifest.sourceKey) ||
        !Number.isSafeInteger(manifest.sourceSchemaVersion) ||
        manifest.sourceSchemaVersion < 1 ||
        manifest.sourceSchemaVersion > 4 ||
        !Array.isArray(manifest.entries) ||
        manifest.entries.length !== STORAGE_KEYS.length) {
      fail("Encrypted cleanup manifest имеет неподдерживаемую структуру.");
    }

    for (let index = 0; index < STORAGE_KEYS.length; index += 1) {
      const entry = manifest.entries[index];
      if (!isPlainObject(entry) ||
          entry.key !== STORAGE_KEYS[index] ||
          !(entry.value === null || typeof entry.value === "string")) {
        fail("Cleanup manifest содержит неизвестный ключ или некорректный snapshot entry.");
      }
    }
    const sourceEntry = manifest.entries.find(entry => entry.key === manifest.sourceKey);
    if (!sourceEntry || typeof sourceEntry.value !== "string" || sourceEntry.value.length === 0) {
      fail("Cleanup manifest не содержит исходный source key.");
    }
    return manifest;
  }

  function createMigrationToken() {
    if (!root || !root.crypto || typeof root.crypto.getRandomValues !== "function") {
      fail("Для migration token требуется Web Crypto в secure browser context.");
    }
    if (root.isSecureContext !== true) {
      fail("Миграция v4→v5 разрешена только в secure browser context.");
    }
    const bytes = new Uint8Array(24);
    root.crypto.getRandomValues(bytes);
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    if (!root.btoa) fail("Base64 API недоступен.");
    return root.btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  }

  function ensureNoUnresolvedKeys(snapshot) {
    if (snapshot.recoveryKeys.length > 0) {
      throw new MigrationConflictError(
        "Обнаружены recovery backup keys с потенциально единственной копией повреждённых данных. Сначала восстановите/экспортируйте их отдельно; миграция не удаляет recovery backups автоматически."
      );
    }
    if (snapshot.unknownWorkbenchKeys.length > 0) {
      throw new MigrationConflictError(
        "Обнаружены неизвестные ключи пространства BI&GO: " +
        snapshot.unknownWorkbenchKeys.join(", ") +
        ". Миграция остановлена, чтобы не удалять неизвестные данные."
      );
    }
  }

  function verifyV5Plaintext(plaintext, expectedPlaintext) {
    if (typeof plaintext !== "string" || plaintext !== expectedPlaintext) {
      fail("Read-back проверки не совпал с исходным сериализованным v5 snapshot.");
    }
    let parsed;
    try {
      parsed = JSON.parse(plaintext);
    } catch (error) {
      fail("Read-back v5 snapshot не является корректным JSON.");
    }
    validateV5State(parsed);
    return parsed;
  }

  function cleanupLegacyKeys(storage, manifest) {
    validateStorage(storage);
    validateCleanupManifest(manifest);

    const current = captureLegacyStorage(storage);
    ensureNoUnresolvedKeys(current);

    const expectedByKey = new Map(manifest.entries.map(entry => [entry.key, entry.value]));
    for (const entry of manifest.entries) {
      const actual = current.entries.find(item => item.key === entry.key).value;
      if (actual !== null && actual !== entry.value) {
        throw new MigrationConflictError(
          "Legacy key изменился после encrypted snapshot; удаление остановлено: " + entry.key
        );
      }
      if (entry.value === null && actual !== null) {
        throw new MigrationConflictError(
          "Новая legacy запись появилась после старта миграции; удаление остановлено: " + entry.key
        );
      }
      if (expectedByKey.get(entry.key) !== entry.value) {
        throw new MigrationConflictError("Cleanup manifest содержит конфликтующие записи.");
      }
    }

    let removed = 0;
    try {
      for (const entry of manifest.entries) {
        const actual = storage.getItem(entry.key);
        if (actual === null) continue; // Already removed before an interrupted cleanup.
        if (actual !== entry.value) {
          throw new MigrationConflictError(
            "Legacy key был изменён параллельно; не удаляем новую запись: " + entry.key
          );
        }
        storage.removeItem(entry.key);
        removed += 1;
      }
    } catch (error) {
      if (error instanceof MigrationError) throw error;
      throw new MigrationCleanupPendingError(
        "Очистка plaintext keys прервалась. Vault остаётся заблокирован до повторной проверки и завершения cleanup.",
        error
      );
    }

    const after = captureLegacyStorage(storage);
    ensureNoUnresolvedKeys(after);
    const remaining = after.entries.filter(entry => entry.value !== null);
    if (remaining.length > 0) {
      throw new MigrationCleanupPendingError(
        "После очистки остались legacy keys: " + remaining.map(entry => entry.key).join(", ")
      );
    }
    return removed;
  }

  async function verifyActiveVault(options, dependencies, passphrase, expectedPlaintext) {
    const migrationState = await dependencies.idbApi.readMigrationState(options.db);
    if (!migrationState) {
      throw new MigrationConflictError("Migration cleanup marker отсутствует; нечего восстанавливать.");
    }

    const active = await dependencies.idbApi.readActiveForMigrationVerification(options.db, {
      vaultId: migrationState.vaultId,
      revision: migrationState.revision
    });
    const opened = await dependencies.cryptoApi.open(active, passphrase);
    const activeState = JSON.parse(opened.plaintext);
    validateV5State(activeState);

    if (expectedPlaintext !== undefined && opened.plaintext !== expectedPlaintext) {
      fail("Активная запись после promotion не совпала с миграционным snapshot.");
    }

    const manifestOpened = await dependencies.cryptoApi.open(migrationState.cleanupManifest, passphrase);
    let manifest;
    try {
      manifest = JSON.parse(manifestOpened.plaintext);
    } catch (error) {
      fail("Не удалось прочитать зашифрованный cleanup manifest.");
    }
    validateCleanupManifest(manifest);

    if (manifestOpened.context.vaultId !== migrationState.vaultId ||
        migrationState.cleanupManifest.vaultId !== migrationState.vaultId) {
      fail("Cleanup manifest относится к другому vault.");
    }

    return { migrationState, manifest, activeState, activePlaintext: opened.plaintext };
  }

  async function finishCleanup(options, dependencies, passphrase, expectedPlaintext) {
    let verified;
    try {
      verified = await verifyActiveVault(options, dependencies, passphrase, expectedPlaintext);
    } catch (error) {
      if (error instanceof MigrationConflictError &&
          error.message.includes("Migration cleanup marker отсутствует")) {
        throw error;
      }
      error.cleanupPending = true;
      error.resumeRequired = true;
      throw error;
    }

    let removed;
    try {
      removed = cleanupLegacyKeys(options.storage, verified.manifest);
    } catch (error) {
      if (error instanceof MigrationError) {
        error.cleanupPending = true;
        error.resumeRequired = true;
        throw error;
      }
      throw new MigrationCleanupPendingError(
        "Не удалось проверить или очистить legacy localStorage. Migration marker сохранён; повторите resumeCleanup().",
        error
      );
    }

    try {
      // Re-open the encrypted active record while the marker still blocks all ordinary readers/writers.
      const preClearActive = await dependencies.idbApi.readActiveForMigrationVerification(options.db, {
        vaultId: verified.migrationState.vaultId,
        revision: verified.migrationState.revision
      });
      const preClearOpened = await dependencies.cryptoApi.open(preClearActive, passphrase);
      validateV5State(JSON.parse(preClearOpened.plaintext));

      await dependencies.idbApi.clearMigrationState(options.db, {
        vaultId: verified.migrationState.vaultId,
        revision: verified.migrationState.revision
      });

      const marker = await dependencies.idbApi.readMigrationState(options.db);
      if (marker !== null) {
        throw new MigrationCleanupPendingError("Migration marker остался после завершения очистки.");
      }

      const active = await dependencies.idbApi.readActive(options.db);
      if (!active ||
          active.vaultId !== verified.migrationState.vaultId ||
          active.revision !== verified.migrationState.revision) {
        fail("После завершения cleanup активный encrypted vault не прошёл повторную проверку.");
      }

      return Object.freeze({
        vaultId: active.vaultId,
        revision: active.revision,
        removedKeys: removed,
        cleanupPending: false
      });
    } catch (error) {
      if (error instanceof MigrationConflictError ||
          error instanceof MigrationCleanupPendingError) {
        error.cleanupPending = true;
        error.resumeRequired = true;
        throw error;
      }
      throw new MigrationCleanupPendingError(
        "Legacy keys очищены, но финальная проверка encrypted vault/cleanup marker не завершилась. Повторите recovery и не разблокируйте UI.",
        error
      );
    }
  }

  async function migrateV4ToV5(options) {
    if (!isPlainObject(options)) fail("Параметры migrateV4ToV5 должны быть объектом.");
    if (options.backupConfirmed !== true || options.legacyTabsClosed !== true) {
      fail("Для миграции требуется явное подтверждение внешней зашифрованной резервной копии и закрытия всех вкладок v4.");
    }
    if (typeof options.passphrase !== "string" || !options.passphrase) {
      fail("Для миграции требуется парольная фраза v5.");
    }
    if (typeof options.sourceRaw !== "string" || !options.sourceRaw ||
        !STORAGE_KEYS.includes(options.sourceKey)) {
      fail("Передайте точный исходный raw value и ключ, выбранный loadState().");
    }
    if (typeof options.normalizeSource !== "function") {
      fail("Передайте normalizeSource — ту же функцию normalizeState(), которой Workbench загрузил исходную legacy запись.");
    }
    validateV4State(options.state);

    const dependencies = getDependencies(options);
    validateStorage(options.storage);

    const sourceSchemaVersion = validateSourceRaw(options.sourceRaw);
    let parsedSource;
    try {
      parsedSource = JSON.parse(options.sourceRaw);
    } catch (error) {
      fail("Исходная legacy запись не является корректным JSON.");
    }
    let normalizedSource;
    try {
      normalizedSource = await options.normalizeSource(parsedSource);
    } catch (error) {
      throw new MigrationError("Не удалось повторно нормализовать исходную legacy запись.", error);
    }
    validateV4State(normalizedSource);
    if (canonicalJson(comparableNormalizedState(normalizedSource, parsedSource)) !==
        canonicalJson(comparableNormalizedState(options.state, parsedSource))) {
      throw new MigrationConflictError("Переданный state не совпадает с повторно нормализованным sourceRaw; миграция не начата.");
    }

    const snapshot = captureLegacyStorage(options.storage);
    ensureNoUnresolvedKeys(snapshot);

    const selectedSource = selectSource(snapshot);
    if (!selectedSource ||
        selectedSource.key !== options.sourceKey ||
        selectedSource.value !== options.sourceRaw) {
      throw new MigrationConflictError("Источник изменился или отличается от записи, выбранной loadState(); миграция не начата.");
    }

    const migrationState = await dependencies.idbApi.readMigrationState(options.db);
    if (migrationState) {
      throw new MigrationConflictError("В IndexedDB уже есть незавершённая миграция. Используйте resumeCleanup() после проверки vault.");
    }
    const stagingRecord = await dependencies.idbApi.readStagingRecord(options.db);
    if (stagingRecord) {
      throw new MigrationConflictError("В IndexedDB осталась staging запись от предыдущей операции; сначала выполните recovery.");
    }
    const existingActive = await dependencies.idbApi.readActive(options.db);
    if (existingActive) {
      throw new MigrationConflictError("В IndexedDB уже существует active vault; новая миграция не может его перезаписать.");
    }

    const v5State = { ...options.state, schemaVersion: 5 };
    const serializedState = JSON.stringify(v5State);
    if (typeof serializedState !== "string") {
      fail("Не удалось сериализовать нормализованный v4 state.");
    }
    validateV5State(JSON.parse(serializedState));

    let token = null;
    let promoted = false;
    try {
      const context = await dependencies.cryptoApi.createVaultContext(options.passphrase);
      const stagedEnvelope = await dependencies.cryptoApi.seal(serializedState, context, 1);
      const cleanupManifest = {
        format: CLEANUP_FORMAT,
        version: CLEANUP_VERSION,
        sourceKey: selectedSource.key,
        sourceSchemaVersion,
        entries: snapshot.entries
      };
      validateCleanupManifest(cleanupManifest);
      const serializedManifest = JSON.stringify(cleanupManifest);
      const cleanupManifestEnvelope = await dependencies.cryptoApi.seal(serializedManifest, context, 2);
      token = createMigrationToken();

      await dependencies.idbApi.writeStaging(options.db, token, stagedEnvelope);
      const stagedRead = await dependencies.idbApi.readStaging(options.db, token);
      const stagedOpened = await dependencies.cryptoApi.open(stagedRead, options.passphrase);
      verifyV5Plaintext(stagedOpened.plaintext, serializedState);

      const beforePromotion = captureLegacyStorage(options.storage);
      if (!snapshotsEqual(snapshot, beforePromotion)) {
        throw new MigrationConflictError("Legacy storage изменился во время staging; promotion отменён.");
      }
      ensureNoUnresolvedKeys(beforePromotion);

      await dependencies.idbApi.promoteStaging(options.db, {
        token,
        expectedVaultId: null,
        expectedRevision: 0,
        cleanupManifest: cleanupManifestEnvelope
      });
      promoted = true;

      return await finishCleanup(options, dependencies, options.passphrase, serializedState);
    } catch (error) {
      if (!promoted && token) {
        try {
          await dependencies.idbApi.discardStagingIfUnpromoted(options.db, token);
        } catch (cleanupError) {
          throw new MigrationError(
            "Миграция прервана до promotion, но временную staging запись не удалось удалить. Проверьте IndexedDB recovery.",
            cleanupError
          );
        }
      }
      if (promoted) {
        throw new MigrationCleanupPendingError(
          "Encrypted vault создан, но plaintext cleanup не завершён. Workbench должен оставаться заблокированным; повторите resumeCleanup() после повторной проверки пароля и ключей.",
          error
        );
      }
      throw error;
    }
  }

  async function discardUnpromotedStaging(options) {
    if (!isPlainObject(options) || options.confirmDiscard !== true) {
      fail("Для удаления незавершённого staging требуется явное confirmDiscard=true.");
    }
    const dependencies = getDependencies(options);

    const marker = await dependencies.idbApi.readMigrationState(options.db);
    if (marker) {
      throw new MigrationConflictError("Обнаружен cleanupPending marker. После promotion staging удалять вручную нельзя; используйте resumeCleanup().");
    }

    const active = await dependencies.idbApi.readActive(options.db);
    if (active) {
      throw new MigrationConflictError("Active vault уже существует; staging может быть частью другого процесса и не будет удалён автоматически.");
    }

    const record = await dependencies.idbApi.readStagingRecord(options.db);
    if (!record) {
      return Object.freeze({ discarded: false, reason: "no-staging-record" });
    }

    const discarded = await dependencies.idbApi.discardStagingIfUnpromoted(options.db, record.token);
    if (!discarded) {
      const afterEmpty = await dependencies.idbApi.readStagingRecord(options.db);
      if (afterEmpty) {
        throw new MigrationConflictError("Staging изменился одновременно с recovery; ни active vault, ни staging автоматически не перезаписаны.");
      }
      return Object.freeze({ discarded: false, reason: "staging-already-removed" });
    }
    const remaining = await dependencies.idbApi.readStagingRecord(options.db);
    if (remaining) {
      throw new MigrationError("Staging запись осталась после удаления. Исходный v4 storage не затронут; требуется ручная проверка.");
    }

    return Object.freeze({
      discarded: true,
      vaultId: record.envelope.vaultId,
      revision: record.envelope.revision,
      legacyStorageUntouched: true
    });
  }

  async function resumeCleanup(options) {
    if (!isPlainObject(options)) fail("Параметры resumeCleanup должны быть объектом.");
    if (typeof options.passphrase !== "string" || !options.passphrase) {
      fail("Для восстановления очистки требуется парольная фраза v5.");
    }
    const dependencies = getDependencies(options);
    validateStorage(options.storage);
    return finishCleanup(options, dependencies, options.passphrase);
  }

  return Object.freeze({
    STORAGE_KEYS,
    RECOVERY_PREFIX,
    CLEANUP_FORMAT,
    MigrationError,
    MigrationConflictError,
    MigrationCleanupPendingError,
    captureLegacyStorage,
    validateV4State,
    validateV5State,
    validateSourceRaw,
    validateCleanupManifest,
    migrateV4ToV5,
    discardUnpromotedStaging,
    resumeCleanup
  });
});
