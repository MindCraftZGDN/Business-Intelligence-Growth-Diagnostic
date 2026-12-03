const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync, execFileSync } = require("node:child_process");
const core = require("../tools/bigo-core.js");
const { parseCsv } = require("../tools/compare-pilot-assessments.js");
const {
  REQUIRED_CANDIDATE_COLUMNS,
  REQUIRED_DECISION_COLUMNS,
  evaluatePrioritization,
  renderMarkdown,
  validatePrioritizationInputs
} = require("../tools/report-pilot-prioritization.js");

const BASE = path.join(__dirname, "..", "pilots", "synthetic-case-p001", "prioritization");
function loadCsv(relative) {
  return parseCsv(fs.readFileSync(path.join(BASE, relative), "utf8"));
}
function loadInputs() {
  return {
    candidates: loadCsv("opportunities.csv"),
    decisions: loadCsv("owner-decisions.csv"),
    evidence: parseCsv(fs.readFileSync(
      path.join(__dirname, "..", "pilots", "synthetic-case-p001", "evidence-register.csv"),
      "utf8"
    ))
  };
}

test("prioritization pilot uses the Workbench scoring weights without changing them", () => {
  assert.deepEqual(core.PRIORITY_WEIGHTS, {
    impact: 0.30,
    evidence: 0.25,
    strategicFit: 0.20,
    feasibility: 0.15,
    urgency: 0.10
  });
  const { candidates, decisions, evidence } = loadInputs();
  const report = evaluatePrioritization(candidates, decisions, evidence);
  assert.deepEqual(report.ranked.map(row => [row.opportunity_id, row.score, row.model_rank]), [
    ["OP-101", 3.20, 1],
    ["OP-102", 3.00, 2],
    ["OP-103", 2.85, 3]
  ]);
});

test("risk gate separates comparable, unassessed, and blocked candidates", () => {
  const { candidates, decisions, evidence } = loadInputs();
  const report = evaluatePrioritization(candidates, decisions, evidence);
  assert.deepEqual(report.summary, {
    total: 6,
    scored: 3,
    riskNotAssessed: 2,
    riskBlocked: 1
  });
  assert.equal(report.candidates.find(row => row.opportunity_id === "OP-104").score, null);
  assert.match(report.candidates.find(row => row.opportunity_id === "OP-104").status, /проверка рисков/);
  assert.equal(report.candidates.find(row => row.opportunity_id === "OP-105").score, null);
  assert.equal(report.candidates.find(row => row.opportunity_id === "OP-106").score, null);
  assert.match(report.candidates.find(row => row.opportunity_id === "OP-106").status, /Заблокировано/);
});

test("synthetic owner decision can legitimately differ from model rank", () => {
  const { candidates, decisions, evidence } = loadInputs();
  const report = evaluatePrioritization(candidates, decisions, evidence);
  const arCandidate = report.candidates.find(row => row.opportunity_id === "OP-102");
  const crmCandidate = report.candidates.find(row => row.opportunity_id === "OP-101");
  assert.equal(crmCandidate.model_rank, 1);
  assert.equal(arCandidate.model_rank, 2);
  assert.equal(arCandidate.decisionRecord.owner_priority, "1");
  assert.ok(crmCandidate.score > arCandidate.score);
  const markdown = renderMarkdown(report, { synthetic: true });
  assert.ok(markdown.includes("owner_priority=1"));
  assert.ok(markdown.includes("разница с лидером 0.20"));
  assert.match(markdown, /не является реальным управленческим решением/);
  assert.match(markdown, /Весовые коэффициенты не менялись/);
});

test("prioritization validator rejects unknown source references", () => {
  const { candidates, decisions, evidence } = loadInputs();
  const invalid = candidates.map(row => ({ ...row }));
  invalid[0].source_ids = "E999";
  const errors = validatePrioritizationInputs(invalid, decisions, evidence);
  assert.ok(errors.some(error => error.includes("unknown source_id E999")));
  assert.throws(
    () => evaluatePrioritization(invalid, decisions, evidence),
    /unknown source_id E999/
  );
});

test("every candidate must have one unique synthetic owner decision", () => {
  const { candidates, decisions, evidence } = loadInputs();
  const missing = decisions.slice(1);
  assert.ok(validatePrioritizationInputs(candidates, missing, evidence)
    .some(error => error.includes("Missing owner decision for OP-101")));
  const duplicate = [...decisions, { ...decisions[0] }];
  assert.ok(validatePrioritizationInputs(candidates, duplicate, evidence)
    .some(error => error.includes("duplicate decision for OP-101")));
});

test("CLI produces a report with both numerical ranking and decision log", () => {
  const root = path.join(__dirname, "..");
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "bigo-prioritization-"));
  const output = path.join(temporary, "prioritization.md");
  try {
    execFileSync(process.execPath, [
      path.join(root, "tools/report-pilot-prioritization.js"),
      path.join(root, "pilots/synthetic-case-p001/prioritization/opportunities.csv"),
      path.join(root, "pilots/synthetic-case-p001/evidence-register.csv"),
      path.join(root, "pilots/synthetic-case-p001/prioritization/owner-decisions.csv"),
      output,
      "--synthetic"
    ], { cwd: root, stdio: "pipe" });
    const markdown = fs.readFileSync(output, "utf8");
    assert.match(markdown, /OP-101/);
    assert.match(markdown, /3\.20/);
    assert.match(markdown, /OP-102/);
    assert.ok(markdown.includes("Evidence A/B/C/D"));
    assert.ok(markdown.includes("Собственник P-001"));
    assert.ok(markdown.includes("2026-01-15"));
    assert.ok(markdown.includes("Стресс-тест, не факт P-001"));
    assert.ok(markdown.includes("owner_priority=1"));
    assert.ok(markdown.includes("разница с лидером 0.20"));
    assert.match(markdown, /Заблокировано: критический риск/);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});

test("CLI rejects an unknown evidence ID and does not create a report", () => {
  const root = path.join(__dirname, "..");
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "bigo-prioritization-bad-"));
  const badCandidates = path.join(temporary, "opportunities.csv");
  const output = path.join(temporary, "should-not-exist.md");
  try {
    const original = fs.readFileSync(
      path.join(root, "pilots/synthetic-case-p001/prioritization/opportunities.csv"),
      "utf8"
    );
    fs.writeFileSync(badCandidates, original.replace("E05;E06", "E999"), "utf8");
    const result = spawnSync(process.execPath, [
      path.join(root, "tools/report-pilot-prioritization.js"),
      badCandidates,
      path.join(root, "pilots/synthetic-case-p001/evidence-register.csv"),
      path.join(root, "pilots/synthetic-case-p001/prioritization/owner-decisions.csv"),
      output
    ], { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /unknown source_id E999/);
    assert.equal(fs.existsSync(output), false);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});


test("all five prioritization criteria require a separate rationale", () => {
  const { candidates, decisions, evidence } = loadInputs();
  const invalid = candidates.map(row => ({ ...row }));
  invalid[0].urgency_basis = "";
  const errors = validatePrioritizationInputs(invalid, decisions, evidence);
  assert.ok(errors.some(error => error.includes("urgency_basis is required")));
});

test("report exposes separate rationale for each numerical criterion", () => {
  const { candidates, decisions, evidence } = loadInputs();
  const report = evaluatePrioritization(candidates, decisions, evidence);
  const markdown = renderMarkdown(report);
  assert.ok(markdown.includes("Impact (3/5)"));
  assert.ok(markdown.includes("Evidence score (3/5)"));
  assert.ok(markdown.includes("Strategic fit (4/5)"));
  assert.ok(markdown.includes("Feasibility (3/5)"));
  assert.ok(markdown.includes("Urgency (3/5)"));
});


test("owner priority ranks must be unique positive integers", () => {
  const { candidates, decisions, evidence } = loadInputs();
  const invalid = decisions.map(row => ({ ...row }));
  invalid[0].owner_priority = "1";
  invalid[1].owner_priority = "1";
  const errors = validatePrioritizationInputs(candidates, invalid, evidence);
  assert.ok(errors.some(error => error.includes("duplicate owner_priority 1")));
});


test("real-pilot CSV templates exactly match the prioritization CLI schema", () => {
  const root = path.join(__dirname, "..");
  const candidateHeader = fs.readFileSync(
    path.join(root, "pilots/templates/opportunity-prioritization-template.csv"),
    "utf8"
  ).split(/\r?\n/, 1)[0].split(",");
  const decisionHeader = fs.readFileSync(
    path.join(root, "pilots/templates/owner-decision-log-template.csv"),
    "utf8"
  ).split(/\r?\n/, 1)[0].split(",");
  assert.deepEqual(candidateHeader, REQUIRED_CANDIDATE_COLUMNS);
  assert.deepEqual(decisionHeader, REQUIRED_DECISION_COLUMNS);
});


test("default report mode is neutral and does not claim a synthetic P-001 case", () => {
  const { candidates, decisions, evidence } = loadInputs();
  const report = evaluatePrioritization(candidates, decisions, evidence);
  const markdown = renderMarkdown(report);
  assert.ok(markdown.startsWith("# Отчёт приоритизации возможностей"));
  assert.ok(markdown.includes("Журнал решений собственника"));
  assert.ok(markdown.includes("Сценарий, не наблюдавшийся факт"));
  assert.ok(!markdown.includes("Синтетический учебный сценарий"));
  assert.ok(!markdown.includes("P-001 полностью синтетический"));
  assert.ok(!markdown.includes("OP-106 помечен как стресс-тест risk gate"));
});

test("synthetic mode explicitly labels the P-001 training scenario", () => {
  const { candidates, decisions, evidence } = loadInputs();
  const report = evaluatePrioritization(candidates, decisions, evidence);
  const markdown = renderMarkdown(report, { synthetic: true });
  assert.ok(markdown.startsWith("# Синтетическая приоритизация возможностей P-001"));
  assert.ok(markdown.includes("Синтетический учебный сценарий"));
  assert.ok(markdown.includes("Синтетический журнал решений"));
  assert.ok(markdown.includes("P-001 полностью синтетический"));
  assert.ok(markdown.includes("OP-106 помечен как стресс-тест risk gate"));
});

test("CLI rejects unknown report flags before reading input files", () => {
  const root = path.join(__dirname, "..");
  const result = spawnSync(process.execPath, [
    path.join(root, "tools/report-pilot-prioritization.js"),
    "missing-opportunities.csv",
    "missing-evidence.csv",
    "missing-decisions.csv",
    "--unknown-flag"
  ], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Usage:/);
});


test("CLI defaults to a neutral report for real-pilot reuse", () => {
  const root = path.join(__dirname, "..");
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "bigo-prioritization-neutral-"));
  const output = path.join(temporary, "real-pilot-report.md");
  try {
    execFileSync(process.execPath, [
      path.join(root, "tools/report-pilot-prioritization.js"),
      path.join(root, "pilots/synthetic-case-p001/prioritization/opportunities.csv"),
      path.join(root, "pilots/synthetic-case-p001/evidence-register.csv"),
      path.join(root, "pilots/synthetic-case-p001/prioritization/owner-decisions.csv"),
      output
    ], { cwd: root, stdio: "pipe" });
    const markdown = fs.readFileSync(output, "utf8");
    assert.ok(markdown.startsWith("# Отчёт приоритизации возможностей"));
    assert.ok(markdown.includes("## Журнал решений собственника"));
    assert.ok(markdown.includes("Сценарий, не наблюдавшийся факт"));
    assert.ok(!markdown.includes("Синтетический учебный сценарий"));
    assert.ok(!markdown.includes("P-001 полностью синтетический"));
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});


test("report escapes untrusted HTML and Markdown from CSV fields", () => {
  const { candidates, decisions, evidence } = loadInputs();
  const unsafeCandidates = candidates.map(row => ({ ...row }));
  const unsafeDecisions = decisions.map(row => ({ ...row }));
  unsafeCandidates[0].title = '<img src=x onerror=alert(1)> [open](javascript:alert(1)) | *bold* \`code\`';
  unsafeDecisions[0].decision_reason = '<svg onload=alert(1)> [click](javascript:alert(1))';
  const report = evaluatePrioritization(unsafeCandidates, unsafeDecisions, evidence);
  const markdown = renderMarkdown(report);

  assert.ok(markdown.includes("&lt;img"));
  assert.ok(markdown.includes("&lt;svg"));
  assert.ok(!markdown.includes("<img"));
  assert.ok(!markdown.includes("<svg"));
  assert.ok(!markdown.includes("[open]("));
  assert.ok(!markdown.includes("[click]("));
  assert.ok(!markdown.includes("*bold*"));
  assert.ok(!markdown.includes("\`code\`"));
  assert.ok(markdown.includes("\\\\|"));
  const unsafeTitle = renderMarkdown(report, { title: "<script>alert(1)</script>" });
  assert.ok(!unsafeTitle.includes("<script>"));
  assert.ok(unsafeTitle.includes("&lt;script&gt;"));
});
