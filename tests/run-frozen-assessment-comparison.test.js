const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { AREA_IDS, AREA_LABELS, parseCsv } = require("../tools/compare-pilot-assessments.js");
const { REQUIRED_COLUMNS: CUSTODY_COLUMNS } = require("../tools/validate-independent-assessment-run.js");
const { safeMarkdownText } = require("../tools/run-frozen-assessment-comparison.js");
const { createManifest, writeManifest, hashFile, safeResolve } =
  require("../tools/pilot-evidence-manifest.js");

const ROOT = path.join(__dirname, "..");
const PRIORITY_DIR = path.join(ROOT, "pilots/synthetic-case-p001/prioritization");
const SYNTHETIC_EVIDENCE = path.join(ROOT, "pilots/synthetic-case-p001/evidence-register.csv");

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function serializeCsv(rows, headers = Object.keys(rows[0] || {})) {
  const quote = value => {
    const text = String(value === undefined || value === null ? "" : value);
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  };
  return [headers.join(","), ...rows.map(row => headers.map(header => quote(row[header])).join(","))].join("\r\n") + "\r\n";
}

function writeFile(root, relativePath, content) {
  const absolute = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, content, "utf8");
  return absolute;
}

function diagnosticRows(score, sourceId = "E01") {
  return AREA_IDS.map(areaId => ({
    area_id: areaId,
    area: AREA_LABELS[areaId],
    applicability: "Применима",
    na_reason: "",
    maturity_score: String(score),
    evidence_grade: "B",
    claim: "Подтверждённое синтетическое утверждение по области " + areaId,
    source_ids: sourceId,
    period: "2025",
    limitations: "Только агрегированные учебные данные",
    confidence: "Средняя",
    next_check: ""
  }));
}

async function createFixture(mode) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bigo-frozen-comparison-"));
  try {
    writeFile(root, "pack/E00-scope.csv", "key,value\ncase,synthetic-test\n");
    writeFile(root, "instructions.md", "# Замороженная инструкция оценщика\nВерсия: test-1\n");

    let evidenceBytes;
    let rowsA;
    let rowsB;
    if (mode === "diagnostic") {
      const evidenceRows = [{
        source_id: "E01",
        title: "Synthetic aggregated evidence",
        period: "2025",
        limitations: "No person-level data"
      }];
      evidenceBytes = serializeCsv(evidenceRows);
      rowsA = diagnosticRows(3);
      rowsB = diagnosticRows(4);
    } else {
      evidenceBytes = fs.readFileSync(SYNTHETIC_EVIDENCE);
      const opportunitiesPath = path.join(PRIORITY_DIR, "opportunities.csv");
      const opportunities = parseCsv(fs.readFileSync(opportunitiesPath, "utf8"));
      rowsA = opportunities.map(row => ({ ...row }));
      rowsB = opportunities.map(row => ({ ...row }));
    }

    writeFile(root, "pack/evidence-register.csv", evidenceBytes);
    const manifest = await createManifest(root, "pack/evidence-manifest.json", [
      "pack/E00-scope.csv",
      "pack/evidence-register.csv"
    ]);
    writeManifest(root, "pack/evidence-manifest.json", manifest);
    const manifestHash = (await hashFile(safeResolve(root, "pack/evidence-manifest.json"))).sha256;

    if (mode === "prioritization") {
      rowsA = rowsA.map(row => ({ ...row, evidence_pack_sha256: manifestHash }));
      rowsB = rowsB.map(row => ({ ...row, evidence_pack_sha256: manifestHash }));
    }

    const formAPath = "submissions/assessor-a.csv";
    const formBPath = "submissions/assessor-b.csv";
    const formABytes = Buffer.from(serializeCsv(rowsA), "utf8");
    const formBBytes = Buffer.from(serializeCsv(rowsB), "utf8");
    writeFile(root, formAPath, formABytes.toString("utf8"));
    writeFile(root, formBPath, formBBytes.toString("utf8"));
    const instructionsHash = (await hashFile(safeResolve(root, "instructions.md"))).sha256;

    const common = {
      pilot_id: "PILOT-ORCHESTRATOR-TEST",
      round_id: "ROUND-01",
      methodology_version: "BI&GO-0.2.0-alpha",
      assessor_role: "Независимый бизнес-аналитик",
      competence_confirmed: "Да",
      conflict_disclosed: "Да",
      conflict_review_status: "Нет конфликта",
      prior_involvement_disclosed: "Да",
      prior_involvement_review_status: "Нет прежней вовлечённости",
      independence_approved: "Да",
      independence_review_ref: "INDEPENDENCE-REVIEW-TEST",
      evidence_manifest_sha256: manifestHash,
      manifest_verified: "Да",
      manifest_verified_at_utc: "2026-12-04T09:50:00.000Z",
      instructions_sha256: instructionsHash,
      other_form_seen_before_submission: "Нет",
      discussion_before_submission: "Нет"
    };
    const custodyRows = [
      {
        ...common,
        reviewer_slot: "A",
        assessor_id: "ASSESSOR-A",
        assessment_file: formAPath,
        assessment_sha256: sha256(formABytes),
        submitted_at_utc: "2026-12-04T10:00:00.000Z",
        coordinator_received_at_utc: "2026-12-04T10:10:00.000Z"
      },
      {
        ...common,
        reviewer_slot: "B",
        assessor_id: "ASSESSOR-B",
        assessment_file: formBPath,
        assessment_sha256: sha256(formBBytes),
        submitted_at_utc: "2026-12-04T10:05:00.000Z",
        coordinator_received_at_utc: "2026-12-04T10:11:00.000Z"
      }
    ];
    const custodyCsv = serializeCsv(custodyRows, CUSTODY_COLUMNS);
    const custodyPath = "assessment-custody.csv";
    writeFile(root, custodyPath, custodyCsv);

    return {
      root,
      mode,
      custodyPath,
      instructionsPath: "instructions.md",
      manifestPath: "pack/evidence-manifest.json",
      evidenceRegisterPath: "pack/evidence-register.csv",
      manifestHash,
      custodyHash: sha256(Buffer.from(custodyCsv, "utf8")),
      custodyRows,
      formAPath,
      formBPath
    };
  } catch (error) {
    fs.rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

function runCli(f, options = {}) {
  const script = path.join(ROOT, "tools/run-frozen-assessment-comparison.js");
  const registerPath = options.evidenceRegisterPath || f.evidenceRegisterPath;
  const reportPath = options.reportPath || "comparison.md";
  const args = [
    script,
    options.mode || f.mode,
    f.custodyPath,
    f.instructionsPath,
    f.manifestPath,
    f.manifestHash,
    f.custodyHash,
    registerPath,
    reportPath
  ];
  return spawnSync(process.execPath, args, { cwd: f.root, encoding: "utf8" });
}


test("provenance path is flattened and Markdown-escaped", () => {
  const escaped = safeMarkdownText("pack\n- # [evil](url) | <script>x</script> `code`");
  assert.equal(escaped.includes(String.fromCharCode(10)), false);
  assert.ok(escaped.includes("\\|"));
  assert.ok(escaped.includes("\\["));
  assert.ok(escaped.includes("\\`"));
  assert.ok(escaped.includes("&lt;script&gt;"));
  assert.ok(escaped.includes("&amp;lt;script&amp;gt;") === false);
});

test("single command verifies custody and runs a diagnostic comparison", async () => {
  const f = await createFixture("diagnostic");
  try {
    const result = runCli(f);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Проверенный отчёт создан/);
    assert.match(result.stdout, /Сравнение выполнено только после проверки/);
    const report = fs.readFileSync(path.join(f.root, "comparison.md"), "utf8");
    assert.match(report, /проверенное сравнение независимых оценок/i);
    assert.match(report, /SHA-256 evidence manifest/);
    assert.match(report, /SHA-256 custody register/);
    assert.match(report, /SHA-256 evidence register/);
    assert.match(report, /SHA-256 инструкции/);
    assert.match(report, /SHA-256 формы A/);
    assert.match(report, /SHA-256 формы B/);
    assert.match(report, /D01/);
    assert.match(report, /описательная сводка одного кейса/);
    assert.doesNotMatch(report, /синтетического учебного кейса/);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("single command verifies custody and runs a prioritization comparison", async () => {
  const f = await createFixture("prioritization");
  try {
    const result = runCli(f);
    assert.equal(result.status, 0, result.stderr);
    const report = fs.readFileSync(path.join(f.root, "comparison.md"), "utf8");
    assert.match(report, /OP-101/);
    assert.match(report, /evidence_pack_sha256|SHA-256 evidence manifest/i);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("runner rejects a different evidence register and creates no report", async () => {
  const f = await createFixture("diagnostic");
  try {
    writeFile(f.root, "outside-register.csv",
      "source_id,title,period,limitations\nE999,Unfrozen register,2025,Not in manifest\n");
    const result = runCli(f, { evidenceRegisterPath: "outside-register.csv" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /не включён в доверенный frozen evidence manifest/i);
    assert.match(result.stderr, /отчёт не создан/i);
    assert.equal(fs.existsSync(path.join(f.root, "comparison.md")), false);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("runner rejects an assessment changed after custody validation", async () => {
  const f = await createFixture("diagnostic");
  try {
    writeFile(f.root, f.formAPath, "area_id,score\nD01,1\n");
    const result = runCli(f);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /SHA-256 формы не совпадает|изменилась после проверки custody/i);
    assert.equal(fs.existsSync(path.join(f.root, "comparison.md")), false);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("runner rejects prioritization forms bound to a different manifest hash", async () => {
  const f = await createFixture("prioritization");
  try {
    const raw = fs.readFileSync(path.join(f.root, f.formBPath), "utf8");
    const rows = parseCsv(raw).map(row => ({ ...row, evidence_pack_sha256: "f".repeat(64) }));
    const changed = serializeCsv(rows);
    writeFile(f.root, f.formBPath, changed);
    const rowB = f.custodyRows.find(row => row.reviewer_slot === "B");
    rowB.assessment_sha256 = sha256(Buffer.from(changed, "utf8"));
    const custodyCsv = serializeCsv(f.custodyRows, CUSTODY_COLUMNS);
    writeFile(f.root, f.custodyPath, custodyCsv);
    f.custodyHash = sha256(Buffer.from(custodyCsv, "utf8"));

    const result = runCli(f);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /evidence_pack_sha256.*отличный от доверенного/i);
    assert.equal(fs.existsSync(path.join(f.root, "comparison.md")), false);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("runner refuses to overwrite an existing comparison report", async () => {
  const f = await createFixture("diagnostic");
  try {
    const existing = writeFile(f.root, "comparison.md", "keep this file");
    const result = runCli(f);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /уже существует|EEXIST|File exists/i);
    assert.equal(fs.readFileSync(existing, "utf8"), "keep this file");
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});
