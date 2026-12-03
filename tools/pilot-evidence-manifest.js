#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const MANIFEST_SCHEMA_VERSION = 1;
const HASH_ALGORITHM = "SHA-256";
const MAX_MANIFEST_SIZE_BYTES = 10 * 1024 * 1024;

function normalizeRelativePath(value) {
  if (typeof value !== "string") {
    throw new Error("Путь должен быть строкой.");
  }
  const raw = value.replace(/\\/g, "/");
  if (/[\x00-\x1F\x7F]/.test(raw)) {
    throw new Error("Путь не должен содержать управляющие символы.");
  }
  if (!raw || raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) {
    throw new Error("Путь должен быть относительным к рабочей папке: " + JSON.stringify(value));
  }

  const parts = raw.split("/");
  if (parts.some(part => !part || part === "." || part === "..")) {
    throw new Error("Путь не должен содержать пустые сегменты, '.' или '..': " + JSON.stringify(value));
  }
  for (const part of parts) {
    if (/[<>:"|?*]/.test(part)) {
      throw new Error("Путь содержит символ, запрещённый в Windows: " + JSON.stringify(part));
    }
    if (/[. ]$/.test(part)) {
      throw new Error("Сегмент пути не должен заканчиваться точкой или пробелом: " + JSON.stringify(part));
    }
    const windowsBaseName = part.split(".")[0].toUpperCase();
    if (["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9"].includes(windowsBaseName)) {
      throw new Error("Зарезервированное имя файла Windows запрещено: " + JSON.stringify(part));
    }
  }
  return parts;
}

function safeResolve(root, relativePath, options = {}) {
  const { mustExist = true, expectedType = "file" } = options;
  const rootPath = fs.realpathSync(root);
  const parts = normalizeRelativePath(relativePath);
  let current = rootPath;

  for (let index = 0; index < parts.length; index += 1) {
    current = path.join(current, parts[index]);
    const isLast = index === parts.length - 1;
    let stat;

    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if (!mustExist && isLast && error.code === "ENOENT") {
        continue;
      }
      throw new Error("Не удалось открыть путь " + relativePath + ": " + error.message);
    }

    if (stat.isSymbolicLink()) {
      throw new Error("Символические ссылки запрещены в evidence pack: " + relativePath);
    }
    if (!isLast && !stat.isDirectory()) {
      throw new Error("Компонент пути не является папкой: " + relativePath);
    }
    if (isLast && mustExist) {
      if (expectedType === "file" && !stat.isFile()) {
        throw new Error("Ожидался обычный файл: " + relativePath);
      }
      if (expectedType === "directory" && !stat.isDirectory()) {
        throw new Error("Ожидалась папка: " + relativePath);
      }
    }
    if (isLast && !mustExist && stat) {
      throw new Error("Файл манифеста уже существует: " + relativePath);
    }
  }

  const relative = path.relative(rootPath, current);
  if (!relative || relative === ".." ||
    relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
    throw new Error("Путь выходит за пределы рабочей папки: " + relativePath);
  }
  return current;
}

async function hashFile(filePath) {
  // Проверяем объект пути до открытия, а затем сравниваем его с открытым descriptor.
  // O_NOFOLLOW предотвращает подмену обычного файла символической ссылкой там,
  // где этот флаг поддерживается операционной системой.
  const pathStat = fs.lstatSync(filePath, { bigint: true });
  if (pathStat.isSymbolicLink() || !pathStat.isFile()) {
    throw new Error("Для хеширования разрешены только обычные файлы: " + filePath);
  }

  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  const handle = await fs.promises.open(filePath, flags);
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile()) {
      throw new Error("Открытый объект не является обычным файлом: " + filePath);
    }
    if (before.dev !== pathStat.dev || before.ino !== pathStat.ino) {
      throw new Error("Файл был подменён между проверкой пути и открытием: " + filePath);
    }
    if (before.size > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error("Размер файла превышает безопасный диапазон Node.js: " + filePath);
    }

    const hash = crypto.createHash("sha256");
    const stream = handle.createReadStream({ autoClose: false });
    for await (const chunk of stream) {
      hash.update(chunk);
    }

    const after = await handle.stat({ bigint: true });
    const changedDuringRead =
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs;

    if (changedDuringRead) {
      throw new Error("Файл изменился во время вычисления SHA-256: " + filePath);
    }

    return {
      sizeBytes: Number(after.size),
      sha256: hash.digest("hex"),
      // Internal file identity lets custody validation detect hard-link aliases.
      // It is deliberately not serialized into the public evidence manifest.
      fileIdentity: {
        device: after.dev.toString(),
        inode: after.ino.toString()
      }
    };
  } finally {
    await handle.close();
  }
}

async function readStableFile(filePath) {
  const pathStat = fs.lstatSync(filePath, { bigint: true });
  if (pathStat.isSymbolicLink() || !pathStat.isFile()) {
    throw new Error("Для чтения разрешены только обычные файлы: " + filePath);
  }

  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  const handle = await fs.promises.open(filePath, flags);
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.dev !== pathStat.dev || before.ino !== pathStat.ino) {
      throw new Error("Файл был подменён между проверкой пути и открытием: " + filePath);
    }
    if (before.size > BigInt(MAX_MANIFEST_SIZE_BYTES)) {
      throw new Error("Манифест превышает допустимый размер 10 MiB.");
    }

    const content = await handle.readFile();
    const after = await handle.stat({ bigint: true });
    const changedDuringRead =
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs ||
      BigInt(content.length) !== after.size;

    if (changedDuringRead) {
      throw new Error("Файл изменился во время чтения: " + filePath);
    }
    return content;
  } finally {
    await handle.close();
  }
}

function manifestPathKey(relativePath) {
  return normalizeRelativePath(relativePath).join("/").normalize("NFC").toLowerCase();
}

function validateManifest(manifest, manifestRelativePath = null) {
  const errors = [];
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    return ["Манифест должен быть JSON-объектом."];
  }
  if (manifest.schemaVersion !== MANIFEST_SCHEMA_VERSION) {
    errors.push("Неподдерживаемая schemaVersion манифеста.");
  }
  if (manifest.hashAlgorithm !== HASH_ALGORITHM) {
    errors.push("hashAlgorithm должен быть " + HASH_ALGORITHM + ".");
  }
  if (typeof manifest.createdAt !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(manifest.createdAt) ||
    !Number.isFinite(Date.parse(manifest.createdAt))) {
    errors.push("createdAt должен содержать корректную дату ISO 8601 в UTC.");
  }
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    errors.push("Манифест должен содержать непустой массив files.");
    return errors;
  }

  const seen = new Set();
  let manifestKey = null;
  if (manifestRelativePath) {
    try {
      manifestKey = manifestPathKey(manifestRelativePath);
    } catch (error) {
      errors.push("Некорректный путь манифеста: " + error.message);
    }
  }

  manifest.files.forEach((entry, index) => {
    const label = "files[" + index + "]";
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      errors.push(label + " должен быть объектом.");
      return;
    }

    try {
      const parts = normalizeRelativePath(entry.path);
      const normalized = parts.join("/");
      const key = normalized.normalize("NFC").toLowerCase();
      if (seen.has(key)) {
        errors.push(label + ": повторяющийся или конфликтующий по регистру путь " + normalized + ".");
      }
      if (manifestKey && key === manifestKey) {
        errors.push(label + ": манифест не может включать сам себя.");
      }
      seen.add(key);
    } catch (error) {
      errors.push(label + ": " + error.message);
    }

    if (!Number.isSafeInteger(entry.sizeBytes) || entry.sizeBytes < 0) {
      errors.push(label + ": sizeBytes должен быть неотрицательным целым числом.");
    }
    if (typeof entry.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(entry.sha256)) {
      errors.push(label + ": sha256 должен содержать 64 шестнадцатеричных символа.");
    }
  });

  return errors;
}

async function createManifest(root, manifestRelativePath, inputPaths) {
  if (!Array.isArray(inputPaths) || inputPaths.length === 0) {
    throw new Error("Нужно указать хотя бы один файл evidence pack.");
  }

  const manifestParts = normalizeRelativePath(manifestRelativePath);
  const manifestName = manifestParts.join("/");
  const seen = new Set();
  const files = [];

  for (const input of inputPaths) {
    const parts = normalizeRelativePath(input);
    const relative = parts.join("/");
    if (manifestPathKey(relative) === manifestPathKey(manifestName)) {
      throw new Error("Сам манифест нельзя включать в список файлов evidence pack.");
    }
    if (seen.has(relative)) {
      throw new Error("Файл указан повторно: " + relative);
    }
    seen.add(relative);

    const absolute = safeResolve(root, relative);
    const result = await hashFile(absolute);
    files.push({
      path: relative,
      sizeBytes: result.sizeBytes,
      sha256: result.sha256
    });
  }

  // Стабильная сортировка не зависит от локали машины координатора.
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

  const manifest = {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    hashAlgorithm: HASH_ALGORITHM,
    createdAt: new Date().toISOString(),
    files
  };
  const errors = validateManifest(manifest, manifestRelativePath);
  if (errors.length) throw new Error(errors.join("\n"));
  return manifest;
}

async function verifyManifest(root, manifestRelativePath, expectedManifestSha256 = null) {
  const manifestPath = safeResolve(root, manifestRelativePath);
  let rawManifest;
  try {
    rawManifest = await readStableFile(manifestPath);
  } catch (error) {
    throw new Error("Не удалось безопасно прочитать JSON-манифест: " + error.message);
  }

  const manifestSha256 = crypto.createHash("sha256").update(rawManifest).digest("hex");
  if (expectedManifestSha256 !== null) {
    if (typeof expectedManifestSha256 !== "string" || !/^[a-f0-9]{64}$/i.test(expectedManifestSha256)) {
      return {
        ok: false,
        errors: ["Ожидаемый SHA-256 манифеста должен содержать 64 шестнадцатеричных символа."],
        results: [],
        manifestSha256
      };
    }
    if (manifestSha256 !== expectedManifestSha256.toLowerCase()) {
      return {
        ok: false,
        errors: ["SHA-256 манифеста не совпадает с доверенным значением."],
        results: [],
        manifestSha256
      };
    }
  }

  let manifest;
  try {
    manifest = JSON.parse(rawManifest.toString("utf8"));
  } catch (error) {
    throw new Error("Не удалось разобрать JSON-манифест: " + error.message);
  }

  const errors = validateManifest(manifest, manifestRelativePath);
  if (errors.length) {
    return {
      ok: false,
      errors,
      results: [],
      manifestSha256
    };
  }

  const results = [];
  for (const entry of manifest.files) {
    try {
      const absolute = safeResolve(root, entry.path);
      const current = await hashFile(absolute);
      const matchesSize = current.sizeBytes === entry.sizeBytes;
      const matchesHash = current.sha256 === entry.sha256;
      results.push({
        path: entry.path,
        ok: matchesSize && matchesHash,
        expectedSizeBytes: entry.sizeBytes,
        actualSizeBytes: current.sizeBytes,
        expectedSha256: entry.sha256,
        actualSha256: current.sha256
      });
    } catch (error) {
      results.push({
        path: entry.path,
        ok: false,
        error: error.message
      });
    }
  }

  return {
    ok: results.every(result => result.ok),
    errors: [],
    results,
    manifestSha256
  };
}

function writeManifest(root, relativePath, manifest) {
  const errors = validateManifest(manifest, relativePath);
  if (errors.length) {
    throw new Error("Нельзя записать некорректный манифест:\n- " + errors.join("\n- "));
  }
  const outputPath = safeResolve(root, relativePath, { mustExist: false });
  const content = JSON.stringify(manifest, null, 2) + "\n";
  if (Buffer.byteLength(content, "utf8") > MAX_MANIFEST_SIZE_BYTES) {
    throw new Error("Манифест превышает допустимый размер 10 MiB.");
  }
  fs.writeFileSync(outputPath, content, { encoding: "utf8", flag: "wx" });
  return outputPath;
}

async function main(argv = process.argv.slice(2)) {
  const [command, ...args] = argv;
  const root = process.cwd();

  try {
    if (command === "create") {
      if (args.length < 2) {
        console.error("Использование: node tools/pilot-evidence-manifest.js create <manifest.json> <file1> [file2 ...]");
        return 2;
      }
      const [manifestPath, ...inputPaths] = args;
      const manifest = await createManifest(root, manifestPath, inputPaths);
      const outputPath = writeManifest(root, manifestPath, manifest);
      const manifestIntegrity = await hashFile(outputPath);
      console.log("Манифест создан: " + path.relative(root, outputPath) +
        " (" + manifest.files.length + " файлов).");
      console.log("SHA-256 манифеста: " + manifestIntegrity.sha256);
      console.log("Содержимое исходных файлов не копировалось.");
      return 0;
    }

    if (command === "verify") {
      if (args.length !== 2) {
        console.error("Использование: node tools/pilot-evidence-manifest.js verify <manifest.json> <trusted-manifest-sha256>");
        return 2;
      }
      const result = await verifyManifest(root, args[0], args[1]);
      for (const item of result.results) {
        console.log((item.ok ? "OK  " : "FAIL") + " " + item.path);
      }
      if (result.manifestSha256) console.log("SHA-256 манифеста: " + result.manifestSha256);
      for (const error of result.errors) console.error(error);
      if (!result.ok) {
        console.error("Проверка evidence pack не пройдена.");
        return 1;
      }
      console.log("Evidence pack подтверждён: доверенный hash манифеста и все размеры/SHA-256 совпадают.");
      return 0;
    }

    console.error("Команда должна быть create или verify.");
    console.error("Использование: node tools/pilot-evidence-manifest.js create|verify ...");
    return 2;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}

if (require.main === module) {
  main().then(code => {
    process.exitCode = code;
  }).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = {
  MANIFEST_SCHEMA_VERSION,
  HASH_ALGORITHM,
  normalizeRelativePath,
  safeResolve,
  validateManifest,
  hashFile,
  readStableFile,
  createManifest,
  verifyManifest,
  writeManifest,
  main
};
