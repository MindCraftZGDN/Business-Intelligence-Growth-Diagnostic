(function (root, factory) {
  "use strict";
  const api = factory(root);
  if (typeof module === "object" && module && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.BigoVaultSession = api;
  }
})(typeof globalThis === "object" ? globalThis : this, function (root) {
  "use strict";

  const DEFAULT_IDLE_TIMEOUT_MS = 15 * 60 * 1000;
  const DEFAULT_ABSOLUTE_TIMEOUT_MS = 8 * 60 * 60 * 1000;
  const DEFAULT_LOCK_WARNING_MS = 60 * 1000;
  const DEFAULT_CHANNEL_NAME = "bigo-workbench-v5-session";

  class VaultSessionError extends Error {
    constructor(message, cause) {
      super(message);
      this.name = "VaultSessionError";
      if (cause !== undefined) this.cause = cause;
    }
  }

  class VaultSessionLockedError extends VaultSessionError {
    constructor(message) {
      super(message || "Vault заблокирован. Разблокируйте его парольной фразой.");
      this.name = "VaultSessionLockedError";
    }
  }

  class VaultSessionConflictError extends VaultSessionError {
    constructor(message, cause) {
      super(message || "Vault изменился в другой вкладке. Сохранение приостановлено.", cause);
      this.name = "VaultSessionConflictError";
      this.conflict = true;
    }
  }

  function fail(message) {
    throw new VaultSessionError(message);
  }

  function isPlainObject(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  }

  function cloneJson(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function validateV5State(state) {
    if (!isPlainObject(state) ||
        state.schemaVersion !== 5 ||
        !Array.isArray(state.diagnostic) ||
        state.diagnostic.length !== 9 ||
        !isPlainObject(state.finance) ||
        !isPlainObject(state.financeProvided) ||
        !Array.isArray(state.priorities) ||
        !Array.isArray(state.initiatives) ||
        !Array.isArray(state.decisions)) {
      fail("Состояние не соответствует схеме BI&GO Workbench v5.");
    }
    return state;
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
        typeof idbApi.readMigrationState !== "function" ||
        typeof idbApi.readStagingRecord !== "function" ||
        typeof idbApi.compareAndSwap !== "function") {
      fail("Не загружен совместимый BigoVaultIDB.");
    }
    return { cryptoApi, idbApi };
  }

  function validateTimeout(value, label) {
    if (!Number.isSafeInteger(value) || value < 10 || value > 31 * 24 * 60 * 60 * 1000) {
      fail(label + " должен быть целым числом от 10 мс до 31 дня.");
    }
    return value;
  }

  function createSession(options) {
    if (!isPlainObject(options) || !options.db ||
        typeof options.db.transaction !== "function") {
      fail("Для session controller требуется открытое IndexedDB соединение.");
    }

    const dependencies = getDependencies(options);
    const cryptoApi = dependencies.cryptoApi;
    const idbApi = dependencies.idbApi;
    const db = options.db;

    const idleTimeoutMs = validateTimeout(
      options.idleTimeoutMs === undefined ? DEFAULT_IDLE_TIMEOUT_MS : options.idleTimeoutMs,
      "Idle timeout"
    );
    const absoluteTimeoutMs = validateTimeout(
      options.absoluteTimeoutMs === undefined ? DEFAULT_ABSOLUTE_TIMEOUT_MS : options.absoluteTimeoutMs,
      "Absolute timeout"
    );
    if (absoluteTimeoutMs < idleTimeoutMs) {
      fail("Absolute timeout не может быть меньше idle timeout.");
    }
    const defaultWarningMs = Math.min(
      DEFAULT_LOCK_WARNING_MS,
      Math.floor(Math.min(idleTimeoutMs, absoluteTimeoutMs) / 4)
    );
    const lockWarningMs = options.lockWarningMs === undefined ? defaultWarningMs : options.lockWarningMs;
    if (!Number.isSafeInteger(lockWarningMs) || lockWarningMs < 1 ||
        lockWarningMs > 31 * 24 * 60 * 60 * 1000) {
      fail("Lock warning должен быть положительным целым числом не более 31 дня.");
    }
    if (lockWarningMs >= idleTimeoutMs || lockWarningMs >= absoluteTimeoutMs) {
      fail("Lock warning должен наступать раньше idle и absolute timeout.");
    }

    const now = typeof options.now === "function" ? options.now : () => Date.now();
    const setTimer = typeof options.setTimeout === "function" ? options.setTimeout : setTimeout;
    const clearTimer = typeof options.clearTimeout === "function" ? options.clearTimeout : clearTimeout;
    const documentObject = Object.prototype.hasOwnProperty.call(options, "document")
      ? options.document
      : (root && root.document ? root.document : null);

    const callbacks = {
      onUnlocked: typeof options.onUnlocked === "function" ? options.onUnlocked : null,
      onLocked: typeof options.onLocked === "function" ? options.onLocked : null,
      onConflict: typeof options.onConflict === "function" ? options.onConflict : null,
      onUnsaved: typeof options.onUnsaved === "function" ? options.onUnsaved : null,
      onLockWarning: typeof options.onLockWarning === "function" ? options.onLockWarning : null
    };

    let context = null;
    let state = null;
    let draftState = null;
    let vaultId = null;
    let revision = 0;
    let createdAt = 0;
    let lastActivityAt = 0;
    let locked = true;
    let stale = false;
    let dirty = false;
    let closed = false;
    let idleWarningSent = false;
    let absoluteWarningSent = false;
    let timer = null;
    let channel = null;
    let channelAvailable = false;

    const defaultChannelName = DEFAULT_CHANNEL_NAME + ":" +
      (typeof db.name === "string" && db.name ? db.name : "default");
    const channelName = typeof options.channelName === "string" && options.channelName.length > 0
      ? options.channelName
      : defaultChannelName;

    function notify(name, payload) {
      const callback = callbacks[name];
      if (!callback) return;
      try {
        callback(Object.freeze({ ...payload }));
      } catch (error) {
        // UI callbacks must not corrupt storage/session invariants.
      }
    }

    function postMessage(message) {
      if (!channel || typeof channel.postMessage !== "function") return false;
      try {
        channel.postMessage(message);
        return true;
      } catch (error) {
        return false;
      }
    }

    function clearSessionTimer() {
      if (timer !== null) {
        clearTimer(timer);
        timer = null;
      }
    }

    function status() {
      return Object.freeze({
        locked,
        stale,
        dirty,
        vaultId,
        revision: locked ? null : revision,
        idleTimeoutMs,
        absoluteTimeoutMs,
        lockWarningMs,
        crossTabAvailable: channelAvailable
      });
    }

    function lockedGuard() {
      if (closed) fail("Session controller закрыт.");
      if (locked || !context || !state) throw new VaultSessionLockedError();
    }

    function cloneState(value) {
      return cloneJson(value);
    }

    function clearSensitiveReferences() {
      context = null;
      state = null;
      draftState = null;
      vaultId = null;
      revision = 0;
      createdAt = 0;
      lastActivityAt = 0;
      stale = false;
      dirty = false;
      idleWarningSent = false;
      absoluteWarningSent = false;
    }

    function lock(reason = "manual", broadcast = true) {
      if (locked) return false;
      const previousVaultId = vaultId;
      const hadUnsavedChanges = dirty;
      clearSessionTimer();

      if (broadcast && previousVaultId) {
        postMessage({
          type: "LOCK",
          vaultId: previousVaultId,
          reason: String(reason).slice(0, 48)
        });
      }

      locked = true;
      clearSensitiveReferences();
      notify("onLocked", {
        reason,
        hadUnsavedChanges,
        vaultId: previousVaultId,
        status: status()
      });
      return true;
    }

    function markStale(incoming) {
      if (locked || stale) return;
      stale = true;
      const conflictInfo = {
        reason: incoming.reason || "revision-changed",
        vaultId,
        expectedRevision: revision,
        actualRevision: Number.isSafeInteger(incoming.revision) ? incoming.revision : null,
        dirty,
        status: status()
      };
      notify("onConflict", conflictInfo);
    }

    function handleMessage(event) {
      if (closed || locked) return;
      const message = event && event.data;
      if (!isPlainObject(message) || typeof message.type !== "string" ||
          typeof message.vaultId !== "string") return;

      if (message.type === "LOCK") {
        if (message.vaultId === vaultId) lock("remote-lock", false);
        return;
      }

      if (message.type === "REVISION_CHANGED") {
        if (message.vaultId !== vaultId) {
          markStale({ reason: "vault-replaced", revision: Number.isSafeInteger(message.revision) ? message.revision : null });
        } else if (Number.isSafeInteger(message.revision) && message.revision > revision) {
          markStale({ reason: "revision-changed", revision: message.revision });
        }
        return;
      }

      if (message.type === "VAULT_REPLACED") {
        markStale({ reason: "vault-replaced", revision: null });
      }
    }

    function scheduleExpiry() {
      clearSessionTimer();
      if (locked || closed) return;
      const currentTime = now();
      const idleDeadline = lastActivityAt + idleTimeoutMs;
      const absoluteDeadline = createdAt + absoluteTimeoutMs;
      const idleNext = idleWarningSent ? idleDeadline : Math.max(currentTime, idleDeadline - lockWarningMs);
      const absoluteNext = absoluteWarningSent ? absoluteDeadline : Math.max(currentTime, absoluteDeadline - lockWarningMs);
      const nextDeadline = Math.min(idleNext, absoluteNext);
      const delay = Math.max(0, nextDeadline - currentTime);
      timer = setTimer(() => {
        timer = null;
        checkExpiry();
      }, delay);
    }

    function checkExpiry() {
      if (locked || closed) return false;
      const currentTime = now();
      const idleElapsed = currentTime - lastActivityAt;
      const absoluteElapsed = currentTime - createdAt;
      if (absoluteElapsed >= absoluteTimeoutMs) {
        lock("absolute-timeout");
        return false;
      }
      if (idleElapsed >= idleTimeoutMs) {
        lock("idle-timeout");
        return false;
      }

      const idleRemaining = idleTimeoutMs - idleElapsed;
      const absoluteRemaining = absoluteTimeoutMs - absoluteElapsed;
      if (!absoluteWarningSent && absoluteRemaining <= lockWarningMs) {
        absoluteWarningSent = true;
        notify("onLockWarning", {
          reason: "absolute-timeout",
          timeRemainingMs: absoluteRemaining,
          status: status()
        });
        if (locked || closed) return false;
      }
      if (!idleWarningSent && idleRemaining <= lockWarningMs) {
        idleWarningSent = true;
        notify("onLockWarning", {
          reason: "idle-timeout",
          timeRemainingMs: idleRemaining,
          status: status()
        });
        if (locked || closed) return false;
      }
      scheduleExpiry();
      return true;
    }

    function touch() {
      if (locked || closed) return false;
      const currentTime = now();
      const absoluteElapsed = currentTime - createdAt;
      const idleElapsed = currentTime - lastActivityAt;
      if (absoluteElapsed >= absoluteTimeoutMs) {
        lock("absolute-timeout");
        return false;
      }
      if (idleElapsed >= idleTimeoutMs) {
        lock("idle-timeout");
        return false;
      }

      const absoluteRemaining = absoluteTimeoutMs - absoluteElapsed;
      if (!absoluteWarningSent && absoluteRemaining <= lockWarningMs) {
        absoluteWarningSent = true;
        notify("onLockWarning", {
          reason: "absolute-timeout",
          timeRemainingMs: absoluteRemaining,
          status: status()
        });
        if (locked || closed) return false;
      }

      lastActivityAt = currentTime;
      idleWarningSent = false;
      scheduleExpiry();
      return true;
    }

    async function refreshRevision() {
      lockedGuard();
      if (!checkExpiry()) throw new VaultSessionLockedError();

      let latest;
      try {
        latest = await idbApi.readActive(db);
      } catch (error) {
        if (locked || closed) throw new VaultSessionLockedError();
        markStale({ reason: "storage-read-error" });
        throw new VaultSessionConflictError("Не удалось проверить последнюю ревизию vault. Сохранение приостановлено.", error);
      }
      if (locked || closed) throw new VaultSessionLockedError();

      if (!latest ||
          latest.vaultId !== vaultId ||
          latest.revision !== revision) {
        markStale({
          reason: !latest || latest.vaultId !== vaultId ? "vault-replaced" : "revision-changed",
          revision: latest && latest.revision
        });
        return false;
      }
      touch();
      return true;
    }

    async function createVault(passphrase, initialState) {
      if (closed) fail("Session controller закрыт.");
      if (!locked) fail("Сначала заблокируйте текущий vault.");
      validateV5State(initialState);

      const migration = await idbApi.readMigrationState(db);
      if (closed) fail("Session controller закрыт.");
      if (migration) {
        fail("Нельзя создать vault, пока предыдущая миграция не завершила cleanup.");
      }
      const existing = await idbApi.readActive(db);
      if (closed) fail("Session controller закрыт.");
      if (existing) {
        fail("В этом IndexedDB уже существует vault. Используйте unlock().");
      }
      const staging = await idbApi.readStagingRecord(db);
      if (closed) fail("Session controller закрыт.");
      if (staging) {
        fail("В IndexedDB осталась незавершённая staging запись. Сначала восстановите или явно удалите её.");
      }

      const nextContext = await cryptoApi.createVaultContext(passphrase);
      if (closed) fail("Session controller закрыт.");
      const plaintext = JSON.stringify(initialState);
      const envelope = await cryptoApi.seal(plaintext, nextContext, 1);
      if (closed) fail("Session controller закрыт до создания vault.");
      const committed = await idbApi.compareAndSwap(db, { vaultId: null, revision: 0 }, envelope);
      if (closed) {
        throw new VaultSessionError("Vault был создан, но session controller закрылся до разблокировки. Повторите unlock().");
      }

      context = nextContext;
      state = cloneState(initialState);
      draftState = null;
      vaultId = committed.vaultId;
      revision = committed.revision;
      createdAt = now();
      lastActivityAt = createdAt;
      idleWarningSent = false;
      absoluteWarningSent = false;
      locked = false;
      stale = false;
      dirty = false;
      scheduleExpiry();

      postMessage({ type: "REVISION_CHANGED", vaultId, revision });
      notify("onUnlocked", { reason: "created", status: status() });
      return status();
    }

    async function unlock(passphrase) {
      if (closed) fail("Session controller закрыт.");
      if (!locked) fail("Vault уже разблокирован.");
      const envelope = await idbApi.readActive(db);
      if (closed) fail("Session controller закрыт.");
      if (!envelope) fail("В этом IndexedDB нет vault. Сначала создайте защищённый профиль или выполните миграцию v4.");

      const opened = await cryptoApi.open(envelope, passphrase);
      if (closed) fail("Session controller закрыт до завершения unlock.");
      let parsed;
      try {
        parsed = JSON.parse(opened.plaintext);
      } catch (error) {
        fail("Расшифрованный vault содержит некорректный JSON.");
      }
      validateV5State(parsed);
      if (opened.revision !== envelope.revision ||
          opened.context.vaultId !== envelope.vaultId) {
        fail("Расшифрованный vault не совпадает с его активной revision.");
      }

      context = opened.context;
      state = cloneState(parsed);
      draftState = null;
      vaultId = envelope.vaultId;
      revision = envelope.revision;
      createdAt = now();
      lastActivityAt = createdAt;
      idleWarningSent = false;
      absoluteWarningSent = false;
      locked = false;
      stale = false;
      dirty = false;
      scheduleExpiry();

      notify("onUnlocked", { reason: "unlocked", status: status() });
      return status();
    }

    async function save(nextState) {
      lockedGuard();
      if (!checkExpiry()) throw new VaultSessionLockedError();

      validateV5State(nextState);
      const candidate = cloneState(nextState);
      if (stale) {
        draftState = candidate;
        dirty = true;
        notify("onUnsaved", { reason: "stale-vault", status: status() });
        throw new VaultSessionConflictError("Vault устарел из-за изменений в другой вкладке. Черновик сохранён в памяти; обновите его перед следующим сохранением.");
      }

      const plaintext = JSON.stringify(candidate);
      const contextAtStart = context;
      const vaultIdAtStart = vaultId;
      const expectedRevision = revision;
      const nextRevision = expectedRevision + 1;
      const nextEnvelope = await cryptoApi.seal(plaintext, contextAtStart, nextRevision);

      if (closed || locked || context !== contextAtStart) {
        throw new VaultSessionLockedError("Сессия была заблокирована во время подготовки записи; операция отменена.");
      }
      if (!checkExpiry()) {
        throw new VaultSessionLockedError("Срок сессии истёк во время подготовки записи.");
      }
      if (stale || vaultId !== vaultIdAtStart || revision !== expectedRevision) {
        draftState = candidate;
        dirty = true;
        notify("onUnsaved", { reason: "stale-vault", status: status() });
        throw new VaultSessionConflictError("Vault изменился во время подготовки записи; черновик сохранён в памяти.", null);
      }

      let committed;
      try {
        committed = await idbApi.compareAndSwap(
          db,
          { vaultId: vaultIdAtStart, revision: expectedRevision },
          nextEnvelope
        );
      } catch (error) {
        if (closed || locked || context !== contextAtStart) {
          throw new VaultSessionLockedError("Сессия заблокирована; результат незавершённой записи не возвращён в память.");
        }
        draftState = candidate;
        dirty = true;
        if (error && error.name === "VaultConflictError") {
          markStale({ reason: "revision-conflict" });
          throw new VaultSessionConflictError("Другая вкладка сохранила новую revision. Черновик остался в памяти этой вкладки, но автоматическое слияние запрещено.", error);
        }
        notify("onUnsaved", { reason: "storage-write-failed", status: status() });
        throw new VaultSessionError("Не удалось сохранить vault. Черновик остался только в памяти; экспортируйте его до блокировки.", error);
      }

      postMessage({ type: "REVISION_CHANGED", vaultId: vaultIdAtStart, revision: committed.revision });
      if (closed || locked || context !== contextAtStart) {
        // The write was already committed before the lock completed. Do not restore plaintext state.
        return status();
      }

      state = candidate;
      draftState = null;
      revision = committed.revision;
      dirty = false;
      touch();
      return status();
    }

    function getState() {
      lockedGuard();
      return cloneState(dirty && draftState ? draftState : state);
    }

    function getDraft() {
      lockedGuard();
      return dirty && draftState ? cloneState(draftState) : null;
    }

    function onActivity() {
      if (!locked) touch();
    }

    async function onVisibilityChange() {
      if (locked || closed || !documentObject) return;
      if (documentObject.visibilityState === "hidden") return;
      if (!checkExpiry()) return;
      try {
        await refreshRevision();
      } catch (error) {
        // Conflict callback and stale state are already updated by refreshRevision.
      }
    }

    function attachListeners() {
      if (!documentObject || typeof documentObject.addEventListener !== "function") return;
      documentObject.addEventListener("pointerdown", onActivity, true);
      documentObject.addEventListener("keydown", onActivity, true);
      documentObject.addEventListener("touchstart", onActivity, true);
      documentObject.addEventListener("input", onActivity, true);
      documentObject.addEventListener("visibilitychange", onVisibilityChange, true);
    }

    function detachListeners() {
      if (!documentObject || typeof documentObject.removeEventListener !== "function") return;
      documentObject.removeEventListener("pointerdown", onActivity, true);
      documentObject.removeEventListener("keydown", onActivity, true);
      documentObject.removeEventListener("touchstart", onActivity, true);
      documentObject.removeEventListener("input", onActivity, true);
      documentObject.removeEventListener("visibilitychange", onVisibilityChange, true);
    }

    function initialiseChannel() {
      if (Object.prototype.hasOwnProperty.call(options, "createBroadcastChannel")) {
        if (typeof options.createBroadcastChannel === "function") {
          try {
            channel = options.createBroadcastChannel(channelName);
          } catch (error) {
            channel = null;
          }
        }
      } else {
        const Channel = options.BroadcastChannelCtor === null
          ? null
          : (options.BroadcastChannelCtor || (root && root.BroadcastChannel));
        if (typeof Channel === "function") {
          try {
            channel = new Channel(channelName);
          } catch (error) {
            channel = null;
          }
        }
      }

      if (channel) {
        channelAvailable = true;
        channel.onmessage = handleMessage;
      }
    }

    initialiseChannel();
    attachListeners();

    function close() {
      if (closed) return false;
      if (!locked) lock("controller-closed");
      closed = true;
      clearSessionTimer();
      detachListeners();
      if (channel && typeof channel.close === "function") {
        try { channel.close(); } catch (error) {}
      }
      channel = null;
      channelAvailable = false;
      return true;
    }

    return Object.freeze({
      createVault,
      unlock,
      save,
      lock,
      touch,
      refreshRevision,
      getState,
      getDraft,
      getStatus: status,
      isUnlocked: () => !locked && !closed,
      close
    });
  }

  return Object.freeze({
    DEFAULT_IDLE_TIMEOUT_MS,
    DEFAULT_ABSOLUTE_TIMEOUT_MS,
    DEFAULT_LOCK_WARNING_MS,
    DEFAULT_CHANNEL_NAME,
    VaultSessionError,
    VaultSessionLockedError,
    VaultSessionConflictError,
    validateV5State,
    createSession
  });
});
