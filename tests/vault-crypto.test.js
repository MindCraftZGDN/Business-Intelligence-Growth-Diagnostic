"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const VaultCrypto = require("../tools/bigo-vault-crypto.js");

const PASSPHRASE = "Correct Horse Battery Stable 2026!";
const PAYLOAD = JSON.stringify({
  schemaVersion: 5,
  diagnostic: [{ note: "Строка клиента не должна попадать в открытый контейнер." }],
  finance: { revenue: 123456 },
  decisions: []
});

function changedBase64(value) {
  return (value[0] === "A" ? "B" : "A") + value.slice(1);
}

test("создаёт vault с неэкспортируемым ключом и восстанавливает UTF-8 payload", async () => {
  const context = await VaultCrypto.createVaultContext(PASSPHRASE);
  assert.equal(context.key.type, "secret");
  assert.equal(context.key.extractable, false);
  assert.equal(context.key.algorithm.name, "AES-GCM");
  assert.deepEqual([...context.key.usages].sort(), ["decrypt", "encrypt"]);
  assert.equal(Buffer.from(context.salt, "base64").byteLength, 16);
  assert.equal(Buffer.from(context.vaultId.replace(/-/g, "+").replace(/_/g, "/") + "==", "base64").byteLength, 16);

  const envelope = await VaultCrypto.seal(PAYLOAD, context, 1);
  const opened = await VaultCrypto.open(envelope, PASSPHRASE);
  assert.equal(opened.plaintext, PAYLOAD);
  assert.equal(opened.revision, 1);
  assert.equal(opened.context.vaultId, context.vaultId);
  assert.equal(opened.context.key.extractable, false);
  assert.equal(envelope.format, "bigo-encrypted-vault");
  assert.equal(envelope.schemaVersion, 5);
  assert.equal(envelope.cipher.name, "AES-GCM");
  assert.equal(envelope.cipher.keyLength, 256);
  assert.equal(envelope.cipher.tagLength, 128);
  assert.equal(Buffer.from(envelope.cipher.iv, "base64").byteLength, 12);
  assert.equal(Buffer.from(envelope.kdf.salt, "base64").byteLength, 16);
});

test("каждая операция seal использует новый 96-bit IV", async () => {
  const context = await VaultCrypto.createVaultContext(PASSPHRASE);
  const first = await VaultCrypto.seal("first", context, 1);
  const second = await VaultCrypto.seal("second", context, 2);
  assert.notEqual(first.cipher.iv, second.cipher.iv);
  assert.equal((await VaultCrypto.open(first, PASSPHRASE)).plaintext, "first");
  assert.equal((await VaultCrypto.open(second, PASSPHRASE)).plaintext, "second");
});

test("неверная парольная фраза не расшифровывает envelope", async () => {
  const context = await VaultCrypto.createVaultContext(PASSPHRASE);
  const envelope = await VaultCrypto.seal(PAYLOAD, context, 1);
  await assert.rejects(
    () => VaultCrypto.open(envelope, "A Different Incorrect Password 2026!"),
    /Не удалось открыть vault/
  );
});

test("изменение ciphertext обнаруживается AES-GCM authentication tag", async () => {
  const context = await VaultCrypto.createVaultContext(PASSPHRASE);
  const envelope = await VaultCrypto.seal(PAYLOAD, context, 1);
  const tampered = {
    ...envelope,
    ciphertext: changedBase64(envelope.ciphertext)
  };
  await assert.rejects(
    () => VaultCrypto.open(tampered, PASSPHRASE),
    /Не удалось открыть vault/
  );
});

test("AAD защищает revision, salt и IV как аутентифицируемые метаданные", async () => {
  const context = await VaultCrypto.createVaultContext(PASSPHRASE);
  const envelope = await VaultCrypto.seal(PAYLOAD, context, 3);

  await assert.rejects(
    () => VaultCrypto.open({ ...envelope, revision: 4 }, PASSPHRASE),
    /Не удалось открыть vault/
  );

  await assert.rejects(
    () => VaultCrypto.open({
      ...envelope,
      kdf: { ...envelope.kdf, salt: changedBase64(envelope.kdf.salt) }
    }, PASSPHRASE),
    /Не удалось открыть vault/
  );

  await assert.rejects(
    () => VaultCrypto.open({
      ...envelope,
      cipher: { ...envelope.cipher, iv: changedBase64(envelope.cipher.iv) }
    }, PASSPHRASE),
    /Не удалось открыть vault/
  );
});

test("отклоняет неподдерживаемые версии и параметры до derivation", async () => {
  const context = await VaultCrypto.createVaultContext(PASSPHRASE);
  const envelope = await VaultCrypto.seal(PAYLOAD, context, 1);

  assert.throws(
    () => VaultCrypto.validateEnvelope({ ...envelope, envelopeVersion: 2 }),
    /не поддерживаются/
  );
  assert.throws(
    () => VaultCrypto.validateEnvelope({
      ...envelope,
      kdf: { ...envelope.kdf, iterations: 999999999 }
    }),
    /KDF envelope не поддерживаются/
  );
  assert.throws(
    () => VaultCrypto.validateEnvelope({
      ...envelope,
      cipher: { ...envelope.cipher, tagLength: 64 }
    }),
    /cipher envelope не поддерживаются/
  );
  assert.throws(
    () => VaultCrypto.validateEnvelope({ ...envelope, unexpected: "plaintext" }),
    /неизвестную структуру/
  );
});

test("не принимает некорректные длины IV, salt и ciphertext", async () => {
  const context = await VaultCrypto.createVaultContext(PASSPHRASE);
  const envelope = await VaultCrypto.seal(PAYLOAD, context, 1);

  assert.throws(
    () => VaultCrypto.validateEnvelope({
      ...envelope,
      cipher: { ...envelope.cipher, iv: Buffer.alloc(8).toString("base64") }
    }),
    /IV AES-GCM/
  );
  assert.throws(
    () => VaultCrypto.validateEnvelope({
      ...envelope,
      kdf: { ...envelope.kdf, salt: Buffer.alloc(8).toString("base64") }
    }),
    /Salt должен/
  );
  assert.throws(
    () => VaultCrypto.validateEnvelope({ ...envelope, ciphertext: "AA==" }),
    /Размер ciphertext/
  );
});

test("нормализует Unicode парольную фразу к NFC без изменения её смысла", async () => {
  const composed = "é".repeat(16);
  const decomposed = "e\u0301".repeat(16);
  const context = await VaultCrypto.createVaultContext(composed);
  const envelope = await VaultCrypto.seal("unicode", context, 1);
  const opened = await VaultCrypto.open(envelope, decomposed);
  assert.equal(opened.plaintext, "unicode");
});

test("отвергает короткие/слишком длинные passphrases и plaintext свыше 5 MiB", async () => {
  await assert.rejects(
    () => VaultCrypto.createVaultContext("too-short"),
    /не короче 16/
  );
  await assert.rejects(
    () => VaultCrypto.createVaultContext("x".repeat(1025)),
    /1024 байта/
  );

  const context = await VaultCrypto.createVaultContext(PASSPHRASE);
  await assert.rejects(
    () => VaultCrypto.seal("x".repeat(VaultCrypto.MAX_PLAINTEXT_BYTES + 1), context, 1),
    /ограничение 5 MiB/
  );
});

test("не принимает поддельный или смешанный vault context", async () => {
  const context = await VaultCrypto.createVaultContext(PASSPHRASE);
  const forgedContext = { ...context };
  await assert.rejects(
    () => VaultCrypto.seal("forged", forgedContext, 1),
    /Контекст vault некорректен/
  );
});

test("контейнер не содержит парольную фразу или исходный plaintext", async () => {
  const context = await VaultCrypto.createVaultContext(PASSPHRASE);
  const envelope = await VaultCrypto.seal(PAYLOAD, context, 1);
  const serialized = JSON.stringify(envelope);
  assert.equal(serialized.includes(PASSPHRASE), false);
  assert.equal(serialized.includes(PAYLOAD), false);
  assert.equal(Object.prototype.hasOwnProperty.call(envelope, "key"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(envelope, "passphrase"), false);
});

test("разные vault получают разные salt и vaultId", async () => {
  const first = await VaultCrypto.createVaultContext(PASSPHRASE);
  const second = await VaultCrypto.createVaultContext(PASSPHRASE);
  assert.notEqual(first.salt, second.salt);
  assert.notEqual(first.vaultId, second.vaultId);
});
