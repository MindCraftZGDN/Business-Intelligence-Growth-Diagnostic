(function (root, factory) {
  "use strict";
  const api = factory(root);
  if (typeof module === "object" && module && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.BigoVaultCrypto = api;
  }
})(typeof globalThis === "object" ? globalThis : this, function (root) {
  "use strict";

  const FORMAT = "bigo-encrypted-vault";
  const ENVELOPE_VERSION = 1;
  const SCHEMA_VERSION = 5;
  const KDF_NAME = "PBKDF2";
  const KDF_HASH = "SHA-256";
  const KDF_ITERATIONS = 600000;
  const CIPHER_NAME = "AES-GCM";
  const KEY_LENGTH = 256;
  const TAG_LENGTH = 128;
  const SALT_BYTES = 16;
  const IV_BYTES = 12;
  const VAULT_ID_BYTES = 16;
  const MIN_PASSPHRASE_CODEPOINTS = 16;
  const MAX_PASSPHRASE_BYTES = 1024;
  const MAX_PLAINTEXT_BYTES = 5 * 1024 * 1024;
  const MAX_CIPHERTEXT_BYTES = MAX_PLAINTEXT_BYTES + 16;
  const encoder = new TextEncoder();
  const trustedContexts = new WeakSet();

  function fail(message) {
    throw new Error(message);
  }

  function getCrypto() {
    const isNodeRuntime = typeof process === "object" &&
      !!process.versions && typeof process.versions.node === "string";
    if (!isNodeRuntime && (!root || root.isSecureContext !== true)) {
      fail("Криптографический vault доступен только в безопасном browser context; plaintext fallback запрещён.");
    }
    const provider = root && root.crypto;
    if (!provider || !provider.subtle || typeof provider.getRandomValues !== "function") {
      fail("Web Crypto API недоступен. Требуется поддерживаемый secure context; plaintext fallback запрещён.");
    }
    return provider;
  }

  function isPlainObject(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  }

  function hasExactKeys(value, expected) {
    if (!isPlainObject(value)) return false;
    const actual = Object.keys(value).sort();
    const wanted = expected.slice().sort();
    return actual.length === wanted.length && actual.every((key, index) => key === wanted[index]);
  }

  function toBase64(bytes) {
    let binary = "";
    const chunkSize = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      const chunk = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length));
      binary += String.fromCharCode.apply(null, chunk);
    }
    return root.btoa(binary);
  }

  function fromBase64(value, label, maxBytes) {
    if (typeof value !== "string" || value.length === 0 || value.length > Math.ceil(maxBytes / 3) * 4 + 4) {
      fail("Размер поля " + label + " недопустим.");
    }
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
      fail("Поле " + label + " содержит некорректный base64.");
    }

    let binary;
    try {
      binary = root.atob(value);
    } catch (error) {
      fail("Поле " + label + " содержит некорректный base64.");
    }

    if (binary.length > maxBytes) {
      fail("Поле " + label + " превышает ограничение размера.");
    }
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    if (toBase64(bytes) !== value) {
      fail("Поле " + label + " не является каноническим base64.");
    }
    return bytes;
  }

  function toBase64Url(bytes) {
    return toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  }

  function fromBase64Url(value, label, expectedBytes) {
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) {
      fail("Поле " + label + " содержит некорректный base64url.");
    }
    const standard = value.replace(/-/g, "+").replace(/_/g, "/");
    const padded = standard + "=".repeat((4 - standard.length % 4) % 4);
    const bytes = fromBase64(padded, label, expectedBytes);
    if (bytes.byteLength !== expectedBytes || toBase64Url(bytes) !== value) {
      fail("Поле " + label + " имеет неверную длину.");
    }
    return bytes;
  }

  function randomBytes(length) {
    const bytes = new Uint8Array(length);
    getCrypto().getRandomValues(bytes);
    return bytes;
  }

  function normalizePassphrase(passphrase) {
    if (typeof passphrase !== "string") {
      fail("Парольная фраза должна быть строкой.");
    }
    const normalized = passphrase.normalize("NFC");
    const codepoints = Array.from(normalized).length;
    const bytes = encoder.encode(normalized);
    if (codepoints < MIN_PASSPHRASE_CODEPOINTS) {
      bytes.fill(0);
      fail("Используйте парольную фразу не короче 16 символов.");
    }
    if (bytes.byteLength > MAX_PASSPHRASE_BYTES) {
      bytes.fill(0);
      fail("Парольная фраза превышает ограничение 1024 байта UTF-8.");
    }
    return bytes;
  }

  async function deriveVaultKey(passphraseBytes, salt) {
    const subtle = getCrypto().subtle;
    const material = await subtle.importKey(
      "raw",
      passphraseBytes,
      { name: KDF_NAME },
      false,
      ["deriveKey"]
    );
    return subtle.deriveKey(
      {
        name: KDF_NAME,
        salt,
        iterations: KDF_ITERATIONS,
        hash: KDF_HASH
      },
      material,
      { name: CIPHER_NAME, length: KEY_LENGTH },
      false,
      ["encrypt", "decrypt"]
    );
  }

  function registerVaultContext(vaultId, salt, key) {
    const context = Object.freeze({ vaultId, salt, key });
    trustedContexts.add(context);
    return context;
  }

  function validateVaultContext(context) {
    if (!isPlainObject(context) ||
        !trustedContexts.has(context) ||
        typeof context.vaultId !== "string" ||
        typeof context.salt !== "string" ||
        !context.key ||
        context.key.type !== "secret" ||
        context.key.extractable !== false ||
        !context.key.algorithm ||
        context.key.algorithm.name !== CIPHER_NAME ||
        context.key.algorithm.length !== KEY_LENGTH ||
        !Array.isArray(context.key.usages) ||
        !context.key.usages.includes("encrypt") ||
        !context.key.usages.includes("decrypt")) {
      fail("Контекст vault некорректен или ключ не является неэкспортируемым AES-GCM CryptoKey.");
    }
    fromBase64Url(context.vaultId, "vaultId", VAULT_ID_BYTES);
    const salt = fromBase64(context.salt, "salt", SALT_BYTES);
    if (salt.byteLength !== SALT_BYTES) {
      fail("Salt должен содержать ровно 16 байт.");
    }
    return salt;
  }

  function makeAuthenticatedHeader(envelope) {
    return [
      envelope.format,
      envelope.envelopeVersion,
      envelope.vaultId,
      envelope.revision,
      envelope.schemaVersion,
      envelope.kdf.name,
      envelope.kdf.hash,
      envelope.kdf.iterations,
      envelope.kdf.salt,
      envelope.cipher.name,
      envelope.cipher.keyLength,
      envelope.cipher.tagLength,
      envelope.cipher.iv
    ];
  }

  function validateEnvelope(envelope) {
    if (!hasExactKeys(envelope, [
      "format", "envelopeVersion", "vaultId", "revision", "schemaVersion",
      "kdf", "cipher", "ciphertext"
    ])) {
      fail("Envelope имеет неизвестную структуру или дополнительные поля.");
    }

    if (envelope.format !== FORMAT ||
        envelope.envelopeVersion !== ENVELOPE_VERSION ||
        envelope.schemaVersion !== SCHEMA_VERSION ||
        !Number.isSafeInteger(envelope.revision) ||
        envelope.revision < 1) {
      fail("Формат, версия схемы или revision envelope не поддерживаются.");
    }

    fromBase64Url(envelope.vaultId, "vaultId", VAULT_ID_BYTES);

    if (!hasExactKeys(envelope.kdf, ["name", "hash", "iterations", "salt"]) ||
        envelope.kdf.name !== KDF_NAME ||
        envelope.kdf.hash !== KDF_HASH ||
        envelope.kdf.iterations !== KDF_ITERATIONS) {
      fail("Параметры KDF envelope не поддерживаются.");
    }
    const salt = fromBase64(envelope.kdf.salt, "salt", SALT_BYTES);
    if (salt.byteLength !== SALT_BYTES) {
      fail("Salt должен содержать ровно 16 байт.");
    }

    if (!hasExactKeys(envelope.cipher, ["name", "keyLength", "tagLength", "iv"]) ||
        envelope.cipher.name !== CIPHER_NAME ||
        envelope.cipher.keyLength !== KEY_LENGTH ||
        envelope.cipher.tagLength !== TAG_LENGTH) {
      fail("Параметры cipher envelope не поддерживаются.");
    }
    const iv = fromBase64(envelope.cipher.iv, "iv", IV_BYTES);
    if (iv.byteLength !== IV_BYTES) {
      fail("IV AES-GCM должен содержать ровно 12 байт.");
    }

    const ciphertext = fromBase64(envelope.ciphertext, "ciphertext", MAX_CIPHERTEXT_BYTES);
    if (ciphertext.byteLength < TAG_LENGTH / 8 || ciphertext.byteLength > MAX_CIPHERTEXT_BYTES) {
      fail("Размер ciphertext envelope недопустим.");
    }

    return { salt, iv, ciphertext };
  }

  async function createVaultContext(passphrase) {
    const passphraseBytes = normalizePassphrase(passphrase);
    const salt = randomBytes(SALT_BYTES);
    const vaultId = toBase64Url(randomBytes(VAULT_ID_BYTES));
    try {
      const key = await deriveVaultKey(passphraseBytes, salt);
      return registerVaultContext(vaultId, toBase64(salt), key);
    } finally {
      passphraseBytes.fill(0);
    }
  }

  async function seal(plaintext, context, revision) {
    if (typeof plaintext !== "string") {
      fail("Шифруемая полезная нагрузка должна быть строкой UTF-8.");
    }
    if (!Number.isSafeInteger(revision) || revision < 1) {
      fail("Revision должна быть положительным целым числом.");
    }

    const salt = validateVaultContext(context);
    const plaintextBytes = encoder.encode(plaintext);
    if (plaintextBytes.byteLength > MAX_PLAINTEXT_BYTES) {
      plaintextBytes.fill(0);
      fail("Полезная нагрузка превышает ограничение 5 MiB.");
    }

    const iv = randomBytes(IV_BYTES);
    const envelopeHeader = {
      format: FORMAT,
      envelopeVersion: ENVELOPE_VERSION,
      vaultId: context.vaultId,
      revision,
      schemaVersion: SCHEMA_VERSION,
      kdf: {
        name: KDF_NAME,
        hash: KDF_HASH,
        iterations: KDF_ITERATIONS,
        salt: context.salt
      },
      cipher: {
        name: CIPHER_NAME,
        keyLength: KEY_LENGTH,
        tagLength: TAG_LENGTH,
        iv: toBase64(iv)
      }
    };

    try {
      const encrypted = await getCrypto().subtle.encrypt(
        {
          name: CIPHER_NAME,
          iv,
          additionalData: encoder.encode(JSON.stringify(makeAuthenticatedHeader(envelopeHeader))),
          tagLength: TAG_LENGTH
        },
        context.key,
        plaintextBytes
      );
      return Object.freeze({
        ...envelopeHeader,
        ciphertext: toBase64(new Uint8Array(encrypted))
      });
    } finally {
      plaintextBytes.fill(0);
      salt.fill(0);
    }
  }

  async function open(envelope, passphrase) {
    const validated = validateEnvelope(envelope);
    const passphraseBytes = normalizePassphrase(passphrase);
    let key;
    try {
      key = await deriveVaultKey(passphraseBytes, validated.salt);
    } finally {
      passphraseBytes.fill(0);
    }

    try {
      const plaintextBuffer = await getCrypto().subtle.decrypt(
        {
          name: CIPHER_NAME,
          iv: validated.iv,
          additionalData: encoder.encode(JSON.stringify(makeAuthenticatedHeader(envelope))),
          tagLength: TAG_LENGTH
        },
        key,
        validated.ciphertext
      );

      if (plaintextBuffer.byteLength > MAX_PLAINTEXT_BYTES) {
        fail("Расшифрованная полезная нагрузка превышает ограничение 5 MiB.");
      }

      const plaintextBytes = new Uint8Array(plaintextBuffer);
      try {
        const plaintext = new TextDecoder("utf-8", { fatal: true }).decode(plaintextBytes);
        return Object.freeze({
          plaintext,
          revision: envelope.revision,
          context: registerVaultContext(envelope.vaultId, envelope.kdf.salt, key)
        });
      } finally {
        plaintextBytes.fill(0);
      }
    } catch (error) {
      // Deliberately avoid distinguishing wrong passphrase from authenticated-data tampering.
      fail("Не удалось открыть vault. Проверьте парольную фразу и целостность контейнера.");
    }
  }

  return Object.freeze({
    FORMAT,
    ENVELOPE_VERSION,
    SCHEMA_VERSION,
    KDF_ITERATIONS,
    MAX_PLAINTEXT_BYTES,
    MIN_PASSPHRASE_CODEPOINTS,
    createVaultContext,
    seal,
    open,
    validateEnvelope
  });
});
