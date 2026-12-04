"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Session = require("../tools/bigo-vault-session.js");

function fakeDependencies() {
  return {
    cryptoApi: {
      createVaultContext: async () => ({}),
      seal: async () => ({}),
      open: async () => ({})
    },
    idbApi: {
      readActive: async () => null,
      readMigrationState: async () => null,
      readStagingRecord: async () => null,
      compareAndSwap: async () => ({ vaultId: "vault", revision: 1 })
    }
  };
}

function fakeDb() {
  return { name: "session-contract-db", transaction() {} };
}

function makeState(version = 5) {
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

test("exports documented defaults and session controller operations", () => {
  assert.equal(Session.DEFAULT_IDLE_TIMEOUT_MS, 15 * 60 * 1000);
  assert.equal(Session.DEFAULT_ABSOLUTE_TIMEOUT_MS, 8 * 60 * 60 * 1000);
  assert.equal(Session.DEFAULT_LOCK_WARNING_MS, 60 * 1000);
  assert.equal(typeof Session.createSession, "function");
  assert.equal(typeof Session.validateV5State, "function");
});

test("validates v5 state and rejects v4 or incomplete structures", () => {
  assert.equal(Session.validateV5State(makeState()).schemaVersion, 5);
  assert.throws(() => Session.validateV5State(makeState(4)), /схеме BI&GO Workbench v5/);
  assert.throws(() => Session.validateV5State({ schemaVersion: 5, diagnostic: [] }), /схеме BI&GO Workbench v5/);
});

test("starts locked by default and refuses reads/writes until unlock", async () => {
  const session = Session.createSession({
    db: fakeDb(),
    ...fakeDependencies(),
    BroadcastChannelCtor: null,
    document: null
  });
  assert.equal(session.getStatus().locked, true);
  assert.equal(session.isUnlocked(), false);
  assert.throws(() => session.getState(), /Vault заблокирован/);
  assert.throws(() => session.getDraft(), /Vault заблокирован/);
  await assert.rejects(() => session.save(makeState()), /Vault заблокирован/);
  assert.equal(session.close(), true);
  assert.equal(session.getStatus().locked, true);
});

test("rejects invalid idle/absolute timeout configuration", () => {
  const deps = fakeDependencies();
  assert.throws(() => Session.createSession({
    db: fakeDb(),
    ...deps,
    idleTimeoutMs: 0,
    BroadcastChannelCtor: null,
    document: null
  }), /Idle timeout/);
  assert.throws(() => Session.createSession({
    db: fakeDb(),
    ...deps,
    idleTimeoutMs: 200,
    absoluteTimeoutMs: 100,
    BroadcastChannelCtor: null,
    document: null
  }), /Absolute timeout не может быть меньше/);
});

test("does not start a database write when the session locks during async encryption", async () => {
  let active = null;
  let compareCalls = 0;
  let sealCalls = 0;
  let releasePendingSeal;
  const context = { vaultId: "test-vault-context" };
  const idbApi = {
    readActive: async () => active,
    readMigrationState: async () => null,
    readStagingRecord: async () => null,
    compareAndSwap: async (db, expected, envelope) => {
      compareCalls += 1;
      active = envelope;
      return { vaultId: envelope.vaultId, revision: envelope.revision };
    }
  };
  const cryptoApi = {
    createVaultContext: async () => context,
    seal: async (plaintext, vaultContext, revision) => {
      sealCalls += 1;
      if (sealCalls === 2) {
        return new Promise(resolve => {
          releasePendingSeal = () => resolve({
            vaultId: vaultContext.vaultId,
            revision,
            plaintext
          });
        });
      }
      return { vaultId: vaultContext.vaultId, revision, plaintext };
    },
    open: async () => ({})
  };
  const session = Session.createSession({
    db: fakeDb(),
    cryptoApi,
    idbApi,
    BroadcastChannelCtor: null,
    document: null
  });

  await session.createVault("Long Enough Session Test Phrase 2026!", makeState());
  assert.equal(compareCalls, 1);
  const nextState = makeState();
  nextState.finance = { leads: 123 };

  const pendingSave = session.save(nextState);
  assert.equal(typeof releasePendingSeal, "function");
  session.lock("manual-during-encryption");
  releasePendingSeal();

  await assert.rejects(
    () => pendingSave,
    error => error.name === "VaultSessionLockedError"
  );
  assert.equal(compareCalls, 1, "CAS must not start after the session was locked.");
  assert.equal(session.getStatus().locked, true);
  assert.equal(session.isUnlocked(), false);
  session.close();
});

test("rejects a lock warning that is not earlier than both timeout deadlines", () => {
  assert.throws(() => Session.createSession({
    db: fakeDb(),
    ...fakeDependencies(),
    idleTimeoutMs: 100,
    absoluteTimeoutMs: 200,
    lockWarningMs: 100,
    BroadcastChannelCtor: null,
    document: null
  }), /Lock warning должен наступать раньше/);
});

test("emits deterministic idle and absolute lock warnings before blocking", async () => {
  async function runClockScenario({ idleTimeoutMs, absoluteTimeoutMs, warningReason }) {
    let currentTime = 0;
    let nextTimerId = 0;
    const timers = new Map();
    const warnings = [];
    let lockedReason = null;
    let active = null;

    const fakeSetTimeout = (callback, delay) => {
      const id = ++nextTimerId;
      timers.set(id, { callback, at: currentTime + delay });
      return id;
    };
    const fakeClearTimeout = id => timers.delete(id);
    const advance = milliseconds => {
      const target = currentTime + milliseconds;
      while (true) {
        const due = Array.from(timers.entries())
          .filter(([, timer]) => timer.at <= target)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        const [id, timer] = due;
        timers.delete(id);
        currentTime = timer.at;
        timer.callback();
      }
      currentTime = target;
    };

    const context = { vaultId: "clock-test-vault" };
    const cryptoApi = {
      createVaultContext: async () => context,
      seal: async (plaintext, vaultContext, revision) => ({
        vaultId: vaultContext.vaultId,
        revision,
        ciphertext: "not-persisted-by-test"
      }),
      open: async () => ({})
    };
    const idbApi = {
      readActive: async () => active,
      readMigrationState: async () => null,
      readStagingRecord: async () => null,
      compareAndSwap: async (db, expected, envelope) => {
        active = envelope;
        return { vaultId: envelope.vaultId, revision: envelope.revision };
      }
    };
    const session = Session.createSession({
      db: fakeDb(),
      cryptoApi,
      idbApi,
      idleTimeoutMs,
      absoluteTimeoutMs,
      lockWarningMs: 100,
      now: () => currentTime,
      setTimeout: fakeSetTimeout,
      clearTimeout: fakeClearTimeout,
      BroadcastChannelCtor: null,
      document: null,
      onLockWarning: event => warnings.push(event.reason),
      onLocked: event => { lockedReason = event.reason; }
    });

    await session.createVault("Deterministic Session Clock Phrase 2026!", makeState());
    advance(899);
    assert.deepEqual(warnings, []);
    assert.equal(session.isUnlocked(), true);
    advance(1);
    assert.deepEqual(warnings, [warningReason]);
    assert.equal(session.isUnlocked(), true, "Предупреждение не должно само блокировать сессию.");
    advance(100);
    assert.equal(session.getStatus().locked, true);
    assert.equal(lockedReason, warningReason);
    session.close();
  }

  await runClockScenario({
    idleTimeoutMs: 1000,
    absoluteTimeoutMs: 5000,
    warningReason: "idle-timeout"
  });
  await runClockScenario({
    idleTimeoutMs: 5000,
    absoluteTimeoutMs: 1000,
    warningReason: "absolute-timeout"
  });
});

test("user activity resets idle deadline but never moves the absolute deadline", async () => {
  let currentTime = 0;
  let nextTimerId = 0;
  const timers = new Map();
  const warnings = [];
  let lockedReason = null;
  let active = null;

  const fakeSetTimeout = (callback, delay) => {
    const id = ++nextTimerId;
    timers.set(id, { callback, at: currentTime + delay });
    return id;
  };
  const fakeClearTimeout = id => timers.delete(id);
  const advance = milliseconds => {
    const target = currentTime + milliseconds;
    while (true) {
      const due = Array.from(timers.entries())
        .filter(([, timer]) => timer.at <= target)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      const [id, timer] = due;
      timers.delete(id);
      currentTime = timer.at;
      timer.callback();
    }
    currentTime = target;
  };

  const context = { vaultId: "activity-test-vault" };
  const cryptoApi = {
    createVaultContext: async () => context,
    seal: async (plaintext, vaultContext, revision) => ({
      vaultId: vaultContext.vaultId,
      revision,
      ciphertext: "test-only"
    }),
    open: async () => ({})
  };
  const idbApi = {
    readActive: async () => active,
    readMigrationState: async () => null,
    readStagingRecord: async () => null,
    compareAndSwap: async (db, expected, envelope) => {
      active = envelope;
      return { vaultId: envelope.vaultId, revision: envelope.revision };
    }
  };
  const session = Session.createSession({
    db: fakeDb(),
    cryptoApi,
    idbApi,
    idleTimeoutMs: 1000,
    absoluteTimeoutMs: 3000,
    lockWarningMs: 100,
    now: () => currentTime,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    BroadcastChannelCtor: null,
    document: null,
    onLockWarning: event => warnings.push({ reason: event.reason, at: currentTime }),
    onLocked: event => { lockedReason = event.reason; }
  });

  await session.createVault("Idle Versus Absolute Deadline Phrase 2026!", makeState());
  advance(850);
  assert.equal(session.touch(), true);
  advance(900);
  assert.equal(warnings.filter(x => x.reason === "idle-timeout").length, 1);
  assert.equal(session.touch(), true);
  advance(900);
  assert.equal(warnings.filter(x => x.reason === "idle-timeout").length, 2);
  assert.equal(session.touch(), true);
  advance(250);
  assert.equal(warnings.filter(x => x.reason === "absolute-timeout").length, 1);
  assert.equal(session.isUnlocked(), true);
  advance(100);
  assert.equal(session.getStatus().locked, true);
  assert.equal(lockedReason, "absolute-timeout");
  session.close();
});

test("uses database-scoped channel names unless an explicit name is provided", () => {
  let firstName = null;
  const channel = { postMessage() {}, close() {} };
  const first = Session.createSession({
    db: { ...fakeDb(), name: "first-db" },
    ...fakeDependencies(),
    createBroadcastChannel: name => { firstName = name; return channel; },
    document: null
  });
  first.close();
  assert.match(firstName, /first-db/);
});
