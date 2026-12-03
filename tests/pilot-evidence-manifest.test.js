const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const {
  createManifest,
  hashFile,
  verifyManifest,
  validateManifest,
  writeManifest
} = require("../tools/pilot-evidence-manifest.js");

function makeTempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bigo-evidence-pack-"));
}
function writeFile(root, relative, content) {
  const absolute = path.join(root, relative);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, content, "utf8");
  return absolute;
}

test("manifest records sorted relative paths, byte sizes and SHA-256 without file contents", async () => {
  const root = makeTempRoot();
  try {
    writeFile(root, "sources/b.csv", "PRIVATE_B_DATA");
    writeFile(root, "sources/a.csv", "PRIVATE_A_DATA");
    const manifest = await createManifest(root, "evidence-manifest.json", [
      "sources/b.csv", "sources/a.csv"
    ]);

    assert.equal(manifest.schemaVersion, 1);
    assert.equal(manifest.hashAlgorithm, "SHA-256");
    assert.deepEqual(manifest.files.map(file => file.path), ["sources/a.csv", "sources/b.csv"]);
    assert.equal(manifest.files[0].sizeBytes, Buffer.byteLength("PRIVATE_A_DATA"));
    assert.match(manifest.files[0].sha256, /^[a-f0-9]{64}$/);

    const serialized = JSON.stringify(manifest);
    assert.ok(!serialized.includes("PRIVATE_A_DATA"));
    assert.ok(!serialized.includes(root));
    assert.equal(writeManifest(root, "evidence-manifest.json", manifest),
      path.join(root, "evidence-manifest.json"));
    const verified = await verifyManifest(root, "evidence-manifest.json");
    assert.equal(verified.ok, true);
    assert.equal(verified.results.length, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a filename beginning with two dots is not mistaken for traversal", async () => {
  const root = makeTempRoot();
  try {
    writeFile(root, "..draft.csv", "safe file");
    const manifest = await createManifest(root, "manifest.json", ["..draft.csv"]);
    assert.equal(manifest.files[0].path, "..draft.csv");
    writeManifest(root, "manifest.json", manifest);
    const verified = await verifyManifest(root, "manifest.json");
    assert.equal(verified.ok, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("verification detects file content and size changes", async () => {
  const root = makeTempRoot();
  try {
    writeFile(root, "source.csv", "original");
    const manifest = await createManifest(root, "manifest.json", ["source.csv"]);
    writeManifest(root, "manifest.json", manifest);

    fs.writeFileSync(path.join(root, "source.csv"), "changed and longer", "utf8");
    const result = await verifyManifest(root, "manifest.json");
    assert.equal(result.ok, false);
    assert.equal(result.results[0].ok, false);
    assert.notEqual(result.results[0].actualSha256, result.results[0].expectedSha256);
    assert.notEqual(result.results[0].actualSizeBytes, result.results[0].expectedSizeBytes);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("verification reports a missing source file without aborting the other checks", async () => {
  const root = makeTempRoot();
  try {
    writeFile(root, "one.csv", "one");
    writeFile(root, "two.csv", "two");
    const manifest = await createManifest(root, "manifest.json", ["one.csv", "two.csv"]);
    writeManifest(root, "manifest.json", manifest);
    fs.rmSync(path.join(root, "two.csv"));

    const result = await verifyManifest(root, "manifest.json");
    assert.equal(result.ok, false);
    assert.equal(result.results.length, 2);
    assert.equal(result.results.find(item => item.path === "one.csv").ok, true);
    assert.equal(result.results.find(item => item.path === "two.csv").ok, false);
    assert.match(result.results.find(item => item.path === "two.csv").error, /Не удалось открыть путь/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("creation rejects duplicate inputs, traversal and absolute paths", async () => {
  const root = makeTempRoot();
  try {
    writeFile(root, "source.csv", "source");
    await assert.rejects(
      createManifest(root, "manifest.json", ["source.csv", "source.csv"]),
      /указан повторно/
    );
    await assert.rejects(
      createManifest(root, "../outside.json", ["source.csv"]),
      /Путь не должен содержать/
    );
    await assert.rejects(
      createManifest(root, "manifest.json", ["../outside.csv"]),
      /Путь не должен содержать/
    );
    await assert.rejects(
      createManifest(root, "manifest.json", ["bad\nfilename.csv"]),
      /управляющие символы/
    );
    await assert.rejects(
      createManifest(root, "manifest.json", [path.resolve(root, "source.csv")]),
      /Путь должен быть относительным/
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("creation rejects symbolic links in evidence paths", async () => {
  const root = makeTempRoot();
  const external = makeTempRoot();
  try {
    writeFile(external, "outside.csv", "outside");
    fs.symlinkSync(path.join(external, "outside.csv"), path.join(root, "linked.csv"));
    await assert.rejects(
      createManifest(root, "manifest.json", ["linked.csv"]),
      /Символические ссылки запрещены/
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(external, { recursive: true, force: true });
  }
});

test("an existing manifest is never overwritten", async () => {
  const root = makeTempRoot();
  try {
    writeFile(root, "source.csv", "source");
    writeFile(root, "manifest.json", '{"existing":true}');
    const manifest = await createManifest(root, "new-manifest.json", ["source.csv"]);
    assert.throws(() => writeManifest(root, "manifest.json", manifest), /уже существует/);
    assert.equal(fs.readFileSync(path.join(root, "manifest.json"), "utf8"), '{"existing":true}');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("CLI creates and verifies a manifest, then fails verification after tampering", () => {
  const repoRoot = path.join(__dirname, "..");
  const root = makeTempRoot();
  try {
    writeFile(root, "pack/source.csv", "evidence-v1");
    const script = path.join(repoRoot, "tools/pilot-evidence-manifest.js");
    const manifest = "pack/manifest.json";

    const createOutput = execFileSync(process.execPath, [
      script, "create", manifest, "pack/source.csv"
    ], { cwd: root, encoding: "utf8" });
    assert.match(createOutput, /Манифест создан/);
    const manifestHash = createOutput.match(/SHA-256 манифеста: ([a-f0-9]{64})/);
    assert.ok(manifestHash);
    const trustedHash = manifestHash[1];

    const missingTrustedHash = spawnSync(process.execPath, [
      script, "verify", manifest
    ], { cwd: root, encoding: "utf8" });
    assert.equal(missingTrustedHash.status, 2);
    assert.match(missingTrustedHash.stderr, /trusted-manifest-sha256/);

    const blankTrustedHash = spawnSync(process.execPath, [
      script, "verify", manifest, ""
    ], { cwd: root, encoding: "utf8" });
    assert.equal(blankTrustedHash.status, 1);
    assert.match(blankTrustedHash.stderr, /Ожидаемый SHA-256 манифеста/);

    const verifyOutput = execFileSync(process.execPath, [
      script, "verify", manifest, trustedHash
    ], { cwd: root, encoding: "utf8" });
    assert.match(verifyOutput, /Evidence pack подтверждён/);
    assert.ok(verifyOutput.includes(trustedHash));

    const wrongManifestHash = spawnSync(process.execPath, [
      script, "verify", manifest, "0".repeat(64)
    ], { cwd: root, encoding: "utf8" });
    assert.equal(wrongManifestHash.status, 1);
    assert.match(wrongManifestHash.stderr, /не совпадает с доверенным значением/);

    fs.writeFileSync(path.join(root, "pack/source.csv"), "tampered", "utf8");
    const failed = spawnSync(process.execPath, [
      script, "verify", manifest, trustedHash
    ], { cwd: root, encoding: "utf8" });
    assert.equal(failed.status, 1);
    assert.match(failed.stdout, /FAIL pack\/source.csv/);
    assert.match(failed.stderr, /Проверка evidence pack не пройдена/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test("writeManifest rejects an invalid manifest schema", () => {
  const root = makeTempRoot();
  try {
    assert.throws(
      () => writeManifest(root, "invalid.json", { schemaVersion: 99, files: [] }),
      /Нельзя записать некорректный манифест/
    );
    assert.equal(fs.existsSync(path.join(root, "invalid.json")), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test("file hashing uses the expected SHA-256 and byte count", async () => {
  const root = makeTempRoot();
  try {
    const file = writeFile(root, "source.csv", "evidence-данные");
    const result = await hashFile(file);
    assert.equal(result.sizeBytes, Buffer.byteLength("evidence-данные"));
    assert.equal(
      result.sha256,
      crypto.createHash("sha256").update("evidence-данные").digest("hex")
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("manifest cannot include itself, including case-only path aliases", async () => {
  const root = makeTempRoot();
  try {
    await assert.rejects(
      createManifest(root, "evidence-manifest.json", ["evidence-manifest.json"]),
      /Сам манифест нельзя включать/
    );
    await assert.rejects(
      createManifest(root, "evidence-manifest.json", ["EVIDENCE-MANIFEST.JSON"]),
      /Сам манифест нельзя включать/
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("manifest rejects path collisions that differ only by case or Unicode normalization", () => {
  const base = {
    schemaVersion: 1,
    hashAlgorithm: "SHA-256",
    createdAt: new Date().toISOString(),
    files: []
  };
  const digest = "a".repeat(64);
  const caseCollision = {
    ...base,
    files: [
      { path: "Evidence.csv", sizeBytes: 1, sha256: digest },
      { path: "evidence.csv", sizeBytes: 1, sha256: digest }
    ]
  };
  const unicodeCollision = {
    ...base,
    files: [
      { path: "évidence.csv", sizeBytes: 1, sha256: digest },
      { path: "e" + String.fromCharCode(0x0301) + "vidence.csv", sizeBytes: 1, sha256: digest }
    ]
  };
  assert.ok(validateManifest(caseCollision)
    .some(error => error.includes("конфликтующий по регистру")));
  assert.ok(validateManifest(unicodeCollision)
    .some(error => error.includes("конфликтующий по регистру")));
});

test("verification rejects a manifest that lists itself", async () => {
  const root = makeTempRoot();
  try {
    writeFile(root, "manifest.json", JSON.stringify({
      schemaVersion: 1,
      hashAlgorithm: "SHA-256",
      createdAt: new Date().toISOString(),
      files: [{
        path: "MANIFEST.JSON",
        sizeBytes: 1,
        sha256: "a".repeat(64)
      }]
    }));
    const result = await verifyManifest(root, "manifest.json");
    assert.equal(result.ok, false);
    assert.ok(result.errors.some(error => error.includes("манифест не может включать сам себя")));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("manifest creation time must use the generated UTC ISO format", () => {
  const { validateManifest } = require("../tools/pilot-evidence-manifest.js");
  const invalid = {
    schemaVersion: 1,
    hashAlgorithm: "SHA-256",
    createdAt: "2026-12-03",
    files: [{ path: "source.csv", sizeBytes: 0, sha256: "a".repeat(64) }]
  };
  assert.ok(validateManifest(invalid).some(error => error.includes("ISO 8601 в UTC")));
});


test("manifest paths must be actual strings", () => {
  const invalid = {
    schemaVersion: 1,
    hashAlgorithm: "SHA-256",
    createdAt: new Date().toISOString(),
    files: [{ path: 123, sizeBytes: 1, sha256: "a".repeat(64) }]
  };
  assert.ok(validateManifest(invalid).some(error => error.includes("Путь должен быть строкой")));
});


test("verification checks the trusted manifest hash against the exact parsed bytes", async () => {
  const root = makeTempRoot();
  try {
    writeFile(root, "source.csv", "original");
    const manifest = await createManifest(root, "manifest.json", ["source.csv"]);
    writeManifest(root, "manifest.json", manifest);
    const trustedHash = (await hashFile(path.join(root, "manifest.json"))).sha256;

    const valid = await verifyManifest(root, "manifest.json", trustedHash);
    assert.equal(valid.ok, true);
    assert.equal(valid.manifestSha256, trustedHash);

    fs.appendFileSync(path.join(root, "manifest.json"), " ");
    const substituted = await verifyManifest(root, "manifest.json", trustedHash);
    assert.equal(substituted.ok, false);
    assert.ok(substituted.errors.some(error => error.includes("не совпадает с доверенным значением")));
    assert.equal(substituted.results.length, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test("manifest rejects Windows-only invalid characters, trailing aliases and device names", async () => {
  const root = makeTempRoot();
  try {
    const invalidNames = [
      "bad?.csv",
      "bad:name.csv",
      "trailing.",
      "trailing ",
      "CON.txt",
      "NUL.csv",
      "COM1.log",
      "LPT9.csv",
      "CONIN$"
    ];
    for (const name of invalidNames) {
      await assert.rejects(
        createManifest(root, "manifest.json", [name]),
        /Windows|точкой или пробелом/
      );
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
