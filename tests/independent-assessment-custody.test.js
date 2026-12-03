const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const crypto = require("node:crypto");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { parseCsv } = require("../tools/compare-pilot-assessments.js");
const {
  createManifest,
  writeManifest,
  hashFile,
  safeResolve
} = require("../tools/pilot-evidence-manifest.js");
const {
  REQUIRED_COLUMNS,
  validateCustodyRows,
  validateAssessmentRun
} = require("../tools/validate-independent-assessment-run.js");

function makeTempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bigo-independent-assessment-"));
}
function writeFile(root, relative, content) {
  const absolute = path.join(root, relative);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, content, "utf8");
  return absolute;
}
function toCsv(rows) {
  return [
    REQUIRED_COLUMNS.join(","),
    ...rows.map(row => REQUIRED_COLUMNS.map(key => {
      const value = String(row[key] ?? "");
      return /[",\r\n]/.test(value) ? '"' + value.replace(/"/g, '""') + '"' : value;
    }).join(","))
  ].join("\r\n") + "\r\n";
}
async function fixture() {
  const root = makeTempRoot();
  writeFile(root, "pack/E01.csv", "source_id,title\nE01,Aggregated operational facts\n");
  writeFile(root, "pack/evidence-register.csv", "source_id,title,period,limitations\nE01,Aggregated operational facts,2025,No person-level data\n");
  writeFile(root, "instructions.md", "# Frozen assessor instructions\nVersion 1.0\n");
  writeFile(root, "submissions/assessor-a.csv", "area_id,score\nD01,3\n");
  writeFile(root, "submissions/assessor-b.csv", "area_id,score\nD01,4\n");

  const manifest = await createManifest(root, "pack/evidence-manifest.json", [
    "pack/E01.csv",
    "pack/evidence-register.csv"
  ]);
  writeManifest(root, "pack/evidence-manifest.json", manifest);
  const manifestHash = (await hashFile(safeResolve(root, "pack/evidence-manifest.json"))).sha256;
  const instructionsHash = (await hashFile(safeResolve(root, "instructions.md"))).sha256;
  const aHash = (await hashFile(safeResolve(root, "submissions/assessor-a.csv"))).sha256;
  const bHash = (await hashFile(safeResolve(root, "submissions/assessor-b.csv"))).sha256;

  const common = {
    pilot_id: "PILOT-TEST-01",
    round_id: "ROUND-01",
    methodology_version: "BI&GO-0.2.0-alpha",
    assessor_role: "Независимый бизнес-аналитик",
    competence_confirmed: "Да",
    conflict_disclosed: "Да",
    conflict_review_status: "Нет конфликта",
    prior_involvement_disclosed: "Да",
    prior_involvement_review_status: "Нет прежней вовлечённости",
    independence_approved: "Да",
    independence_review_ref: "INDEPENDENCE-REVIEW-001",
    evidence_manifest_sha256: manifestHash,
    manifest_verified: "Да",
    manifest_verified_at_utc: "2026-12-04T09:50:00.000Z",
    instructions_sha256: instructionsHash,
    other_form_seen_before_submission: "Нет",
    discussion_before_submission: "Нет"
  };
  const rows = [
    {
      ...common,
      reviewer_slot: "A",
      assessor_id: "ASSESSOR-A",
      assessment_file: "submissions/assessor-a.csv",
      assessment_sha256: aHash,
      submitted_at_utc: "2026-12-04T10:00:00.000Z",
      coordinator_received_at_utc: "2026-12-04T10:10:00.000Z"
    },
    {
      ...common,
      reviewer_slot: "B",
      assessor_id: "ASSESSOR-B",
      assessment_file: "submissions/assessor-b.csv",
      assessment_sha256: bHash,
      submitted_at_utc: "2026-12-04T10:05:00.000Z",
      coordinator_received_at_utc: "2026-12-04T10:11:00.000Z"
    }
  ];

  return {
    root,
    rows,
    manifestHash,
    manifestPath: "pack/evidence-manifest.json",
    instructionsPath: "instructions.md",
    options: {
      root,
      get custodyRawContent() { return Buffer.from(toCsv(rows), "utf8"); },
      get trustedCustodySha256() {
        return crypto.createHash("sha256").update(toCsv(rows), "utf8").digest("hex");
      },
      instructionsPath: "instructions.md",
      evidenceManifestPath: "pack/evidence-manifest.json",
      trustedManifestSha256: manifestHash,
      evidenceRegisterPath: "pack/evidence-register.csv"
    }
  };
}

test("validates two independent submissions against one trusted evidence pack and instruction", async () => {
  const f = await fixture();
  try {
    assert.deepEqual(validateCustodyRows(f.rows), []);
    const result = await validateAssessmentRun(f.options);
    assert.equal(result.ok, true);
    assert.deepEqual(result.errors, []);
    assert.equal(result.assessors.length, 2);
    assert.equal(result.assessors.find(row => row.slot === "A").ok, true);
    assert.equal(result.assessors.find(row => row.slot === "B").ok, true);
    assert.equal(result.evidenceManifestSha256, f.manifestHash);
    assert.equal(result.custodyRegisterSha256, f.options.trustedCustodySha256);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("rejects different evidence manifest hashes or missing manifest verification", async () => {
  const f = await fixture();
  try {
    f.rows[1].evidence_manifest_sha256 = "a".repeat(64);
    let result = await validateAssessmentRun(f.options);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some(error => error.includes("один evidence manifest")));

    f.rows[1].evidence_manifest_sha256 = f.manifestHash;
    f.rows[0].manifest_verified = "Нет";
    result = await validateAssessmentRun(f.options);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some(error => error.includes("не подтвердил проверку evidence manifest")));
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("rejects changed instructions and different instruction hashes", async () => {
  const f = await fixture();
  try {
    f.rows[1].instructions_sha256 = "b".repeat(64);
    let result = await validateAssessmentRun(f.options);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some(error => error.includes("одна инструкция")));

    f.rows[1].instructions_sha256 = f.rows[0].instructions_sha256;
    writeFile(f.root, "instructions.md", "# Altered instructions\n");
    result = await validateAssessmentRun(f.options);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some(error => error.includes("hash инструкции не совпадает")));
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("rejects changed or missing assessment submissions", async () => {
  const f = await fixture();
  try {
    writeFile(f.root, "submissions/assessor-b.csv", "area_id,score\nD01,1\n");
    let result = await validateAssessmentRun(f.options);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some(error => error.includes("SHA-256 формы не совпадает")));

    f.rows[1].assessment_file = "submissions/missing.csv";
    result = await validateAssessmentRun(f.options);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some(error => error.includes("не удалось безопасно проверить форму")));
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("rejects duplicate assessor identities, reviewer slots and submission files", async () => {
  const f = await fixture();
  try {
    const sameAssessor = f.rows.map(row => ({ ...row }));
    sameAssessor[1].assessor_id = sameAssessor[0].assessor_id;
    assert.ok(validateCustodyRows(sameAssessor).some(error => error.includes("assessor_id должен быть уникальным")));

    const sameFile = f.rows.map(row => ({ ...row }));
    sameFile[1].assessment_file = sameFile[0].assessment_file;
    assert.ok(validateCustodyRows(sameFile).some(error => error.includes("разные файлы форм")));

    const sameSlot = f.rows.map(row => ({ ...row }));
    sameSlot[1].reviewer_slot = "A";
    assert.ok(validateCustodyRows(sameSlot).some(error => error.includes("ровно один слот A")));
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("rejects unreviewed conflicts, prior involvement and broken blinding", async () => {
  const f = await fixture();
  try {
    f.rows[0].conflict_review_status = "Не допускается";
    f.rows[1].other_form_seen_before_submission = "Да";
    f.rows[1].discussion_before_submission = "Да";
    f.rows[1].prior_involvement_review_status = "Не допускается";
    const result = await validateAssessmentRun(f.options);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some(error => error.includes("конфликт интересов не допускает")));
    assert.ok(result.errors.some(error => error.includes("предыдущая вовлечённость не позволяет")));
    assert.ok(result.errors.some(error => error.includes("не должен видеть форму")));
    assert.ok(result.errors.some(error => error.includes("обсуждение оценок")));
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("rejects impossible UTC calendar dates", async () => {
  const f = await fixture();
  try {
    f.rows[0].submitted_at_utc = "2026-02-31T10:00:00.000Z";
    const result = await validateAssessmentRun(f.options);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some(error => error.includes("submitted_at_utc должен быть точным ISO UTC timestamp")));
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("rejects invalid chronology and mismatched round metadata", async () => {
  const f = await fixture();
  try {
    f.rows[0].coordinator_received_at_utc = "2026-12-04T09:00:00.000Z";
    f.rows[1].round_id = "ROUND-02";
    const result = await validateAssessmentRun(f.options);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some(error => error.includes("не может быть раньше")));
    assert.ok(result.errors.some(error => error.includes("одному round_id")));
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("rejects an altered or untrusted evidence manifest", async () => {
  const f = await fixture();
  try {
    const wrongTrustedHash = { ...f.options, trustedManifestSha256: "0".repeat(64) };
    let result = await validateAssessmentRun(wrongTrustedHash);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some(error => error.includes("Проверка evidence pack не пройдена")));

    writeFile(f.root, "pack/evidence-manifest.json", '{"schemaVersion":1}');
    result = await validateAssessmentRun(f.options);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some(error => error.includes("доверенным hash manifest")));
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("CLI validates a custody register and fails after a submission is modified", async () => {
  const f = await fixture();
  try {
    const registerPath = writeFile(f.root, "custody.csv", toCsv(f.rows));
    const script = path.join(__dirname, "..", "tools", "validate-independent-assessment-run.js");
    const trustedCustodyHash = crypto.createHash("sha256")
      .update(fs.readFileSync(registerPath)).digest("hex");
    const args = [
      script,
      "custody.csv",
      f.instructionsPath,
      f.manifestPath,
      f.manifestHash,
      trustedCustodyHash,
      f.options.evidenceRegisterPath
    ];
    const ok = spawnSync(process.execPath, args, { cwd: f.root, encoding: "utf8" });
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /Контроль пройден/);

    writeFile(f.root, "submissions/assessor-a.csv", "changed after submission\n");
    const failed = spawnSync(process.execPath, args, { cwd: f.root, encoding: "utf8" });
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /SHA-256 формы не совпадает/);
    assert.ok(fs.existsSync(registerPath));
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("CLI requires the trusted custody hash as well as the manifest hash", async () => {
  const f = await fixture();
  try {
    writeFile(f.root, "custody.csv", toCsv(f.rows));
    const script = path.join(__dirname, "..", "tools", "validate-independent-assessment-run.js");
    const failed = spawnSync(process.execPath, [
      script,
      "custody.csv",
      "instructions.md",
      "pack/evidence-manifest.json",
      f.manifestHash,
      f.options.trustedCustodySha256
    ], { cwd: f.root, encoding: "utf8" });
    assert.equal(failed.status, 2);
    assert.match(failed.stderr, /trusted-custody-sha256/);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});



test("rejects an altered custody register before parsing its fields", async () => {
  const f = await fixture();
  try {
    const wrongHash = { ...f.options, trustedCustodySha256: "0".repeat(64) };
    const result = await validateAssessmentRun(wrongHash);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some(error => error.includes("SHA-256 custody register не совпадает")));
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("rejects manifest verification time later than assessment submission", async () => {
  const f = await fixture();
  try {
    f.rows[0].manifest_verified_at_utc = "2026-12-04T10:01:00.000Z";
    const result = await validateAssessmentRun(f.options);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some(error => error.includes("должна предшествовать отправке")));
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("rejects two assessment paths that are hard links to the same physical file", async () => {
  const f = await fixture();
  try {
    const first = path.join(f.root, "submissions/assessor-a.csv");
    const second = path.join(f.root, "submissions/assessor-b-hardlink.csv");
    try {
      fs.linkSync(first, second);
    } catch (error) {
      if (["EPERM", "EACCES", "ENOTSUP", "ENOSYS"].includes(error.code)) return;
      throw error;
    }
    f.rows[1].assessment_file = "submissions/assessor-b-hardlink.csv";
    f.rows[1].assessment_sha256 = f.rows[0].assessment_sha256;
    const result = await validateAssessmentRun(f.options);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some(error => error.includes("тот же физический файл через hard link")));
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("rejects protected file aliases using Windows separators", async () => {
  const f = await fixture();
  try {
    f.rows[0].assessment_file = "pack\\evidence-manifest.json";
    const result = await validateAssessmentRun(f.options);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some(error => error.includes("не может совпадать с custody register, инструкцией или evidence manifest")));
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});


test("rejects an evidence register that is not listed in the trusted manifest", async () => {
  const f = await fixture();
  try {
    writeFile(f.root, "outside-register.csv", "source_id,title\nE999,Unfrozen input\n");
    const result = await validateAssessmentRun({
      ...f.options,
      evidenceRegisterPath: "outside-register.csv"
    });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some(error => error.includes("Evidence register не включён в доверенный frozen evidence manifest")));
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("rejects an assessment file that aliases the instruction file", async () => {
  const f = await fixture();
  try {
    f.rows[0].assessment_file = "instructions.md";
    f.rows[0].assessment_sha256 = f.rows[0].instructions_sha256;
    const result = await validateAssessmentRun(f.options);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some(error => error.includes("не может совпадать с custody register, инструкцией или evidence manifest")));
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("CLI rejects a modified custody register before processing submissions", async () => {
  const f = await fixture();
  try {
    const original = toCsv(f.rows);
    writeFile(f.root, "custody.csv", original);
    const trustedCustodyHash = crypto.createHash("sha256").update(original, "utf8").digest("hex");
    writeFile(f.root, "custody.csv", original.replace("ASSESSOR-A", "ASSESSOR-X"));
    const script = path.join(__dirname, "..", "tools", "validate-independent-assessment-run.js");
    const result = spawnSync(process.execPath, [
      script, "custody.csv", f.instructionsPath, f.manifestPath, f.manifestHash,
      trustedCustodyHash, f.options.evidenceRegisterPath
    ], { cwd: f.root, encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /SHA-256 custody register не совпадает с доверенным значением/);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("public custody template has the exact validator schema", () => {
  const templatePath = path.join(
    __dirname, "..", "pilots", "templates", "independent-assessment-custody-template.csv"
  );
  const header = fs.readFileSync(templatePath, "utf8").split(/\r?\n/, 1)[0].split(",");
  assert.deepEqual(header, REQUIRED_COLUMNS);
});
