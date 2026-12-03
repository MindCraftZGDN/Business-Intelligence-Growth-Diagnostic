const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const Core = require("../tools/bigo-core.js");
const { parseCsv } = require("../tools/compare-pilot-assessments.js");
const {
  REQUIRED_COMPARISON_COLUMNS,
  comparePrioritizationAssessments,
  renderMarkdown,
  validateAssessorRows
} = require("../tools/compare-pilot-prioritization.js");

const ROOT = path.join(__dirname, "..");
const PILOT = path.join(ROOT, "pilots/synthetic-case-p001/prioritization");
const EVIDENCE_FILE = path.join(ROOT, "pilots/synthetic-case-p001/evidence-register.csv");
const TEST_EVIDENCE_PACK_SHA256 = "a".repeat(64);

function loadRows(relative) {
  return parseCsv(fs.readFileSync(path.join(PILOT, relative), "utf8"));
}
function loadInputs() {
  return {
    assessorA: loadRows("opportunities.csv").map(row => ({ ...row, evidence_pack_sha256: TEST_EVIDENCE_PACK_SHA256 })),
    assessorB: loadRows("opportunities.csv").map(row => ({ ...row, evidence_pack_sha256: TEST_EVIDENCE_PACK_SHA256 })),
    evidence: parseCsv(fs.readFileSync(EVIDENCE_FILE, "utf8"))
  };
}
function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bigo-double-priority-"));
}

function serializeCsv(rows) {
  const headers = Object.keys(rows[0] || {});
  const quote = value => {
    const text = String(value === undefined || value === null ? "" : value);
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  };
  return [headers.join(","), ...rows.map(row => headers.map(header => quote(row[header])).join(","))].join("\r\n") + "\r\n";
}
test("two identical independent forms reproduce the same current Workbench rankings", () => {
  const { assessorA, assessorB, evidence } = loadInputs();
  const report = comparePrioritizationAssessments(assessorA, assessorB, evidence);

  assert.deepEqual(Core.PRIORITY_WEIGHTS, {
    impact: 0.30,
    evidence: 0.25,
    strategicFit: 0.20,
    feasibility: 0.15,
    urgency: 0.10
  });
  assert.equal(report.opportunity_count, 6);
  assert.equal(report.evidence_pack_sha256, TEST_EVIDENCE_PACK_SHA256);
  assert.equal(report.assessor_a_scored_count, 3);
  assert.equal(report.assessor_b_scored_count, 3);
  assert.equal(report.assessor_a_risk_not_assessed_count, 2);
  assert.equal(report.assessor_b_risk_not_assessed_count, 2);
  assert.equal(report.assessor_a_critical_block_count, 1);
  assert.equal(report.assessor_b_critical_block_count, 1);
  assert.equal(report.both_ranked_count, 3);
  assert.equal(report.rank_exact_agreement, 3);
  assert.equal(report.score_mean_absolute_difference, 0);
  assert.equal(report.rank_mean_absolute_difference, 0);
  assert.equal(report.risk_gate_agreement, 6);
  assert.equal(report.evidence_grade_agreement, 6);
  assert.equal(report.source_set_agreement, 6);
  assert.equal(report.scope_mismatch_count, 0);
  assert.deepEqual(report.candidates.map(row => [
    row.opportunity_id, row.score_a, row.rank_a, row.score_b, row.rank_b
  ]), [
    ["OP-101", 3.20, 1, 3.20, 1],
    ["OP-102", 3.00, 2, 3.00, 2],
    ["OP-103", 2.85, 3, 2.85, 3],
    ["OP-104", null, null, null, null],
    ["OP-105", null, null, null, null],
    ["OP-106", null, null, null, null]
  ]);
  for (const key of ["impact", "evidence", "strategicFit", "feasibility", "urgency"]) {
    assert.deepEqual(report.criteria[key], {
      exact_agreement: 6,
      within_one: 6,
      two_or_more: 0,
      mean_absolute_difference: 0
    });
  }
});

test("criterion differences are visible and independently change the second assessor ranking", () => {
  const { assessorA, assessorB, evidence } = loadInputs();
  assessorB.find(row => row.opportunity_id === "OP-101").impact = "1";
  const report = comparePrioritizationAssessments(assessorA, assessorB, evidence);

  assert.equal(report.criteria.impact.exact_agreement, 5);
  assert.equal(report.criteria.impact.within_one, 5);
  assert.equal(report.criteria.impact.two_or_more, 1);
  assert.equal(report.criteria.impact.mean_absolute_difference, 0.33);
  assert.equal(report.score_mean_absolute_difference, 0.20);
  assert.equal(report.rank_mean_absolute_difference, 1.33);
  const op101 = report.candidates.find(row => row.opportunity_id === "OP-101");
  assert.equal(op101.score_a, 3.20);
  assert.equal(op101.score_b, 2.60);
  assert.equal(op101.rank_a, 1);
  assert.equal(op101.rank_b, 3);
  const op102 = report.candidates.find(row => row.opportunity_id === "OP-102");
  assert.equal(op102.rank_a, 2);
  assert.equal(op102.rank_b, 1);
});

test("critical risk disagreement blocks one assessor's score rather than hiding the mismatch", () => {
  const { assessorA, assessorB, evidence } = loadInputs();
  assessorB.find(row => row.opportunity_id === "OP-101").riskGate = "Критический риск";
  const report = comparePrioritizationAssessments(assessorA, assessorB, evidence);
  const op101 = report.candidates.find(row => row.opportunity_id === "OP-101");

  assert.equal(report.risk_gate_agreement, 5);
  assert.equal(report.assessor_a_scored_count, 3);
  assert.equal(report.assessor_b_scored_count, 2);
  assert.equal(report.assessor_a_critical_block_count, 1);
  assert.equal(report.assessor_b_critical_block_count, 2);
  assert.equal(report.both_ranked_count, 2);
  assert.equal(op101.score_a, 3.20);
  assert.equal(op101.score_b, null);
  assert.equal(op101.rank_a, 1);
  assert.equal(op101.rank_b, null);
  assert.match(op101.status_b, /Заблокировано: критический риск/);
});

test("different opportunity sets are rejected before agreement metrics are calculated", () => {
  const { assessorA, assessorB, evidence } = loadInputs();
  assessorB.pop();
  assert.throws(
    () => comparePrioritizationAssessments(assessorA, assessorB, evidence),
    /Opportunity sets must match exactly/
  );
});

test("scope differences are surfaced as a mismatch rather than averaged away", () => {
  const { assessorA, assessorB, evidence } = loadInputs();
  assessorB.find(row => row.opportunity_id === "OP-102").mechanism =
    "Другая гипотеза с иным причинным механизмом";
  const report = comparePrioritizationAssessments(assessorA, assessorB, evidence);
  const op102 = report.candidates.find(row => row.opportunity_id === "OP-102");

  assert.equal(report.scope_mismatch_count, 1);
  assert.deepEqual(op102.scope_mismatches, ["mechanism"]);
});

test("unknown evidence IDs are rejected independently for each assessor", () => {
  const { assessorA, assessorB, evidence } = loadInputs();
  assessorB[0].source_ids = "E999";
  const errors = validateAssessorRows(assessorB, evidence, "Assessor B");
  assert.ok(errors.some(error => error.includes("unknown source_id E999")));
  assert.throws(
    () => comparePrioritizationAssessments(assessorA, assessorB, evidence),
    /unknown source_id E999/
  );
});

test("opportunity IDs with surrounding whitespace are rejected", () => {
  const { assessorA, assessorB, evidence } = loadInputs();
  assessorA[0].opportunity_id = " OP-101 ";
  const errors = validateAssessorRows(assessorA, evidence, "Assessor A");
  assert.ok(errors.some(error => error.includes("leading or trailing whitespace")));
});

test("report shows five criteria, rationales, sources and descriptive-only interpretation", () => {
  const { assessorA, assessorB, evidence } = loadInputs();
  const report = comparePrioritizationAssessments(assessorA, assessorB, evidence);
  const markdown = renderMarkdown(report);

  assert.ok(markdown.includes("Средняя абсолютная разница итогового score"));
  assert.ok(markdown.includes("Средняя абсолютная разница места"));
  assert.ok(markdown.includes(TEST_EVIDENCE_PACK_SHA256));
  assert.ok(markdown.includes("Допущено к ранжированию A"));
  assert.ok(markdown.includes("Требуется risk review A/B"));
  assert.ok(markdown.includes("Критически заблокировано A/B"));
  assert.ok(markdown.includes("Score = Impact × 0.30 + Evidence × 0.25"));
  assert.ok(markdown.includes("Strategic Fit × 0.20"));
  assert.ok(markdown.includes("Веса взяты из текущего BigoCore без изменений"));
  assert.ok(markdown.includes("Impact"));
  assert.ok(markdown.includes("Evidence"));
  assert.ok(markdown.includes("Strategic Fit"));
  assert.ok(markdown.includes("Feasibility"));
  assert.ok(markdown.includes("Urgency"));
  assert.ok(markdown.includes("E05;E06"));
  assert.ok(markdown.includes("Не рассчитывать kappa/alpha/ICC"));
});

test("report exposes the separate strategic-fit rationale for both assessors", () => {
  const { assessorA, assessorB, evidence } = loadInputs();
  const report = comparePrioritizationAssessments(assessorA, assessorB, evidence);
  const markdown = renderMarkdown(report);
  assert.ok(markdown.includes("A: Прямо поддерживает цель роста выручки"));
  assert.ok(markdown.includes("B: Прямо поддерживает цель роста выручки"));
});

test("comparison report escapes untrusted HTML and Markdown in assessor data and title", () => {
  const { assessorA, assessorB, evidence } = loadInputs();
  const tick = String.fromCharCode(96);
  assessorA[0].title = '<script>alert(1)</script>';
  assessorB[0].title = '<script>alert(1)</script>';
  assessorA[0].claim = '<img src=x onerror=alert(1)> [open](javascript:alert(1)) | *bold* ' + tick + 'code' + tick;
  assessorB[0].claim = '<svg onload=alert(1)> [click](javascript:alert(1))';
  assessorB[0].next_test = '<iframe src=javascript:alert(1)>';
  const report = comparePrioritizationAssessments(assessorA, assessorB, evidence);
  const markdown = renderMarkdown(report, "<script>alert(1)</script>");

  assert.ok(markdown.includes("&lt;script&gt;"));
  assert.ok(markdown.includes("&lt;img"));
  assert.ok(markdown.includes("&lt;svg"));
  assert.ok(markdown.includes("&lt;iframe"));
  assert.ok(!markdown.includes("<script>"));
  assert.ok(!markdown.includes("<img"));
  assert.ok(!markdown.includes("<svg"));
  assert.ok(!markdown.includes("<iframe"));
  assert.ok(!markdown.includes("[open]("));
  assert.ok(!markdown.includes("[click]("));
  assert.ok(!markdown.includes("*bold*"));
  assert.ok(!markdown.includes(tick + "code" + tick));
  assert.ok(markdown.includes("\\|"));
});

test("CLI compares two forms and writes criterion/rank/risk-gate details", () => {
  const root = tempRoot();
  try {
    const fileA = path.join(root, "assessor-a.csv");
    const fileB = path.join(root, "assessor-b.csv");
    const output = path.join(root, "comparison.md");
    const source = fs.readFileSync(path.join(PILOT, "opportunities.csv"), "utf8");
    const rowsA = parseCsv(source).map(row => ({ ...row, evidence_pack_sha256: TEST_EVIDENCE_PACK_SHA256 }));
    const rowsB = parseCsv(source).map(row => ({ ...row, evidence_pack_sha256: TEST_EVIDENCE_PACK_SHA256 }));
    fs.writeFileSync(fileA, serializeCsv(rowsA), "utf8");
    fs.writeFileSync(fileB, serializeCsv(rowsB), "utf8");

    execFileSync(process.execPath, [
      path.join(ROOT, "tools/compare-pilot-prioritization.js"),
      fileA,
      fileB,
      EVIDENCE_FILE,
      output
    ], { cwd: ROOT, stdio: "pipe" });

    const markdown = fs.readFileSync(output, "utf8");
    assert.ok(markdown.includes("OP-101"));
    assert.ok(markdown.includes("3.20"));
    assert.ok(markdown.includes("Strategic Fit"));
    assert.ok(markdown.includes("Risk gate A/B"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("CLI rejects unknown evidence IDs and does not create a report", () => {
  const root = tempRoot();
  try {
    const fileA = path.join(root, "assessor-a.csv");
    const fileB = path.join(root, "assessor-b.csv");
    const output = path.join(root, "must-not-exist.md");
    const source = fs.readFileSync(path.join(PILOT, "opportunities.csv"), "utf8");
    const rowsA = parseCsv(source).map(row => ({ ...row, evidence_pack_sha256: TEST_EVIDENCE_PACK_SHA256 }));
    const rowsB = parseCsv(source).map(row => ({ ...row, evidence_pack_sha256: TEST_EVIDENCE_PACK_SHA256 }));
    rowsA[0].source_ids = "E999";
    fs.writeFileSync(fileA, serializeCsv(rowsA), "utf8");
    fs.writeFileSync(fileB, serializeCsv(rowsB), "utf8");

    const result = spawnSync(process.execPath, [
      path.join(ROOT, "tools/compare-pilot-prioritization.js"),
      fileA,
      fileB,
      EVIDENCE_FILE,
      output
    ], { cwd: ROOT, encoding: "utf8" });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /unknown source_id E999/);
    assert.equal(fs.existsSync(output), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test("assessors must reference the same frozen evidence pack hash", () => {
  const { assessorA, assessorB, evidence } = loadInputs();
  assessorB.forEach(row => {
    row.evidence_pack_sha256 = "b".repeat(64);
  });
  assert.throws(
    () => comparePrioritizationAssessments(assessorA, assessorB, evidence),
    /same frozen evidence pack SHA-256/
  );
});

test("all rows within one assessor form must reference one evidence pack hash", () => {
  const { assessorA, assessorB, evidence } = loadInputs();
  assessorA[0].evidence_pack_sha256 = "b".repeat(64);
  const errors = validateAssessorRows(assessorA, evidence, "Assessor A");
  assert.ok(errors.some(error => error.includes("every opportunity row must reference the same evidence pack")));
  assert.throws(
    () => comparePrioritizationAssessments(assessorA, assessorB, evidence),
    /same evidence pack SHA-256/
  );
});

test("malformed evidence pack hashes are rejected", () => {
  const { assessorA, assessorB, evidence } = loadInputs();
  assessorB[0].evidence_pack_sha256 = "not-a-sha256";
  const errors = validateAssessorRows(assessorB, evidence, "Assessor B");
  assert.ok(errors.some(error => error.includes("64-character lowercase SHA-256")));
});

test("comparison form schema explicitly requires evidence_pack_sha256", () => {
  assert.ok(REQUIRED_COMPARISON_COLUMNS.includes("evidence_pack_sha256"));
});


test("the independent A/B CSV template matches the comparator schema", () => {
  const template = fs.readFileSync(
    path.join(ROOT, "pilots/templates/independent-opportunity-prioritization-template.csv"),
    "utf8"
  );
  const headers = template.split(/\r?\n/, 1)[0].split(",");
  assert.deepEqual(headers, REQUIRED_COMPARISON_COLUMNS);
  assert.equal(headers.at(-1), "evidence_pack_sha256");
});


test("evidence pack hashes with surrounding whitespace are rejected", () => {
  const { assessorA, assessorB, evidence } = loadInputs();
  assessorA[0].evidence_pack_sha256 = " " + TEST_EVIDENCE_PACK_SHA256;
  const errors = validateAssessorRows(assessorA, evidence, "Assessor A");
  assert.ok(errors.some(error => error.includes("must not contain surrounding whitespace")));
  assert.throws(
    () => comparePrioritizationAssessments(assessorA, assessorB, evidence),
    /surrounding whitespace/
  );
});
