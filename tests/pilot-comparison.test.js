const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const {
  AREA_IDS,
  AREA_LABELS,
  parseCsv,
  validateAssessment,
  validateEvidenceRegister,
  validateSourceReferences,
  compareAssessments,
  renderMarkdown
} = require("../tools/compare-pilot-assessments.js");

function makeAssessment(scores, evidenceOverrides = {}) {
  return AREA_IDS.map((areaId, index) => {
    const score = scores[index];
    return {
      area_id: areaId,
      area: AREA_LABELS[areaId],
      applicability: "Применима",
      na_reason: "",
      maturity_score: score === null ? "" : String(score),
      evidence_grade: evidenceOverrides[areaId] || (score === null ? "D" : "B"),
      claim: score === null ? "Данных недостаточно для оценки." : "Проверяемое утверждение по области " + areaId + ".",
      source_ids: score === null ? "" : "E01;E02",
      period: "2025-01 — 2025-12",
      limitations: "Синтетический учебный пример.",
      confidence: "Средняя",
      next_check: score === null || (evidenceOverrides[areaId] || "B") === "C" || (evidenceOverrides[areaId] || "B") === "D"
        ? "Запросить дополнительный первичный источник."
        : "Проверить вывод на следующем цикле."
    };
  });
}

test("CSV parser supports commas, escaped quotes, and newlines inside quoted cells", () => {
  const rows = parseCsv('id,claim,notes\r\n1,"Клиент сказал, ""нужно быстрее""","первая строка\nвторая строка"\r\n');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].claim, 'Клиент сказал, "нужно быстрее"');
  assert.equal(rows[0].notes, "первая строка\nвторая строка");
});

test("validator requires the same nine areas and prevents score on non-applicable areas", () => {
  const valid = makeAssessment([2, 2, 3, 2, 2, 2, 2, 2, 2]);
  assert.deepEqual(validateAssessment(valid), []);

  const missingArea = valid.slice(0, 8);
  assert.ok(validateAssessment(missingArea).some(error => error.includes("expected exactly 9")));

  const invalid = valid.map(row => ({ ...row }));
  invalid[0].applicability = "Не применима";
  invalid[0].maturity_score = "2";
  invalid[0].na_reason = "";
  const errors = validateAssessment(invalid);
  assert.ok(errors.some(error => error.includes("non-applicable area")));
  assert.ok(errors.some(error => error.includes("na_reason is required")));
});

test("comparator reports descriptive agreement without averaging domains", () => {
  const assessorA = makeAssessment([2, 2, 3, 2, 2, 2, 2, 2, 2], {
    D02: "C", D03: "B", D06: "C", D09: "C"
  });
  const assessorB = makeAssessment([3, 4, 2, 3, 3, 4, 2, 1, 1], {
    D02: "B", D03: "C", D06: "B", D09: "C"
  });
  const report = compareAssessments(assessorA, assessorB);

  assert.equal(report.area_count, 9);
  assert.equal(report.applicability_agreement, 9);
  assert.equal(report.maturity_scored_pairs, 9);
  assert.equal(report.maturity_exact_agreement, 1);
  assert.equal(report.maturity_within_one, 7);
  assert.equal(report.maturity_two_or_more, 2);
  assert.equal(report.maturity_missing_mismatch, 0);
  assert.equal(report.evidence_exact_agreement, 6);
  assert.equal(report.domains.find(row => row.area_id === "D06").score_difference, 2);

  const markdown = renderMarkdown(report);
  assert.match(markdown, /Разница два и более уровня/);
  assert.match(markdown, /D06/);
  assert.match(markdown, /не усредняются/);
  assert.doesNotMatch(markdown, /Средний балл зрелости бизнеса:/);
});

test("comparator separates unscored areas from scored ones", () => {
  const assessorA = makeAssessment([2, 2, 3, 2, 2, 2, 2, 2, null]);
  const assessorB = makeAssessment([2, 2, 3, 2, 2, 2, 2, 2, 1]);
  const report = compareAssessments(assessorA, assessorB);
  assert.equal(report.maturity_scored_pairs, 8);
  assert.equal(report.maturity_missing_mismatch, 1);
  assert.equal(report.maturity_exact_agreement, 8);
});

test("comparator rejects duplicate and inconsistent area identifiers", () => {
  const assessor = makeAssessment([2, 2, 3, 2, 2, 2, 2, 2, 2]);
  const invalid = assessor.map(row => ({ ...row }));
  invalid[8].area_id = "D08";
  assert.throws(
    () => compareAssessments(assessor, invalid),
    /duplicate area_id D08/
  );
});


test("CSV template is a valid nine-area unscored starting point", () => {
  const root = path.join(__dirname, "..");
  const template = parseCsv(fs.readFileSync(
    path.join(root, "pilots/synthetic-case-p001/assessment-template.csv"),
    "utf8"
  ));
  assert.equal(template.length, 9);
  assert.deepEqual(validateAssessment(template), []);
});

test("CLI compares the synthetic forms and writes a Markdown report", () => {
  const root = path.join(__dirname, "..");
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "bigo-pilot-"));
  const output = path.join(temporary, "comparison.md");
  try {
    execFileSync(process.execPath, [
      path.join(root, "tools/compare-pilot-assessments.js"),
      path.join(root, "pilots/synthetic-case-p001/dry-run/assessor-a.csv"),
      path.join(root, "pilots/synthetic-case-p001/dry-run/assessor-b.csv"),
      path.join(root, "pilots/synthetic-case-p001/evidence-register.csv"),
      output
    ], { cwd: root, stdio: "pipe" });
    const report = fs.readFileSync(output, "utf8");
    assert.match(report, /Точное совпадение зрелости \| 1\/9/);
    assert.match(report, /Разница два и более уровня \| 2\/9/);
    assert.match(report, /D06/);
    assert.match(report, /не усредняются/);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});


test("Synthetic case operating facts reconcile across appointments, finance, capacity and service mix", () => {
  const root = path.join(__dirname, "..");
  const facts = parseCsv(fs.readFileSync(
    path.join(root, "pilots/synthetic-case-p001/operating-facts.csv"),
    "utf8"
  ));
  const byId = new Map(facts.map(row => [row.fact_id, row]));
  const value = id => Number(byId.get(id).value);

  assert.equal(value("F05"), value("F06") + value("F07") + value("F08"));
  assert.equal(value("F16"), value("F13") - value("F14") - value("F15"));
  assert.equal(Number((value("F11") / value("F10") * 100).toFixed(1)), value("F12"));
  assert.equal(value("F20") + value("F21") + value("F22"), 100);
});

test("Every synthetic fact and assessment source ID exists in the evidence register", () => {
  const root = path.join(__dirname, "..");
  const base = path.join(root, "pilots/synthetic-case-p001");
  const evidence = parseCsv(fs.readFileSync(path.join(base, "evidence-register.csv"), "utf8"));
  const known = new Set(evidence.map(row => row.source_id));
  const facts = parseCsv(fs.readFileSync(path.join(base, "operating-facts.csv"), "utf8"));
  const assessorA = parseCsv(fs.readFileSync(path.join(base, "dry-run/assessor-a.csv"), "utf8"));
  const assessorB = parseCsv(fs.readFileSync(path.join(base, "dry-run/assessor-b.csv"), "utf8"));

  for (const row of [...facts, ...assessorA, ...assessorB]) {
    for (const sourceId of String(row.source_id || row.source_ids || "").split(";").filter(Boolean)) {
      assert.ok(known.has(sourceId.trim()), "Unknown evidence source ID " + sourceId);
    }
  }
});


test("Evidence register requires unique IDs and complete source metadata", () => {
  const root = path.join(__dirname, "..");
  const evidence = parseCsv(fs.readFileSync(
    path.join(root, "pilots/synthetic-case-p001/evidence-register.csv"),
    "utf8"
  ));
  assert.deepEqual(validateEvidenceRegister(evidence), []);
  const duplicate = [...evidence, { ...evidence[0] }];
  assert.ok(validateEvidenceRegister(duplicate).some(error => error.includes("duplicate source_id")));
});

test("Evidence references in each assessor form must resolve to the register", () => {
  const root = path.join(__dirname, "..");
  const evidence = parseCsv(fs.readFileSync(
    path.join(root, "pilots/synthetic-case-p001/evidence-register.csv"),
    "utf8"
  ));
  const assessor = parseCsv(fs.readFileSync(
    path.join(root, "pilots/synthetic-case-p001/dry-run/assessor-a.csv"),
    "utf8"
  ));
  const validErrors = validateSourceReferences(assessor, evidence, "A");
  assert.deepEqual(validErrors, []);
  const invalid = assessor.map(row => ({ ...row }));
  invalid[0].source_ids = "E999";
  assert.ok(validateSourceReferences(invalid, evidence, "A").some(error => error.includes("unknown source_id E999")));
});

test("CLI rejects a rating that points to a missing evidence ID", () => {
  const root = path.join(__dirname, "..");
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "bigo-evidence-"));
  const badA = path.join(temporary, "assessor-a-bad.csv");
  const output = path.join(temporary, "must-not-exist.md");
  try {
    const original = fs.readFileSync(
      path.join(root, "pilots/synthetic-case-p001/dry-run/assessor-a.csv"),
      "utf8"
    );
    fs.writeFileSync(badA, original.replace("E01;E02", "E999"), "utf8");
    const result = spawnSync(process.execPath, [
      path.join(root, "tools/compare-pilot-assessments.js"),
      badA,
      path.join(root, "pilots/synthetic-case-p001/dry-run/assessor-b.csv"),
      path.join(root, "pilots/synthetic-case-p001/evidence-register.csv"),
      output
    ], { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /unknown source_id E999/);
    assert.equal(fs.existsSync(output), false);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});


test("Evidence grade C without a source is rejected even if maturity is unscored", () => {
  const rows = makeAssessment([null, 2, 3, 2, 2, 2, 2, 2, 2], { D01: "C" });
  rows[0].source_ids = "";
  const errors = validateAssessment(rows);
  assert.ok(errors.some(error => error.includes("source_ids are required for evidence grades A, B and C")));
});


test("comparison report escapes untrusted HTML and Markdown in assessor data and title", () => {
  const scoresA = [1, 2, 2, 2, 2, 2, 2, 2, 2];
  const scoresB = [3, 2, 2, 2, 2, 2, 2, 2, 2];
  const assessorA = makeAssessment(scoresA);
  const assessorB = makeAssessment(scoresB);
  assessorA[0].claim = '<img src=x onerror=alert(1)> [open](javascript:alert(1)) | *bold* \`code\`';
  assessorB[0].claim = '<svg onload=alert(1)> [click](javascript:alert(1))';
  assessorA[0].source_ids = 'E01; <script>alert(1)</script>';
  assessorB[0].next_check = '<iframe src=javascript:alert(1)>';

  const report = compareAssessments(assessorA, assessorB);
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
  assert.ok(!markdown.includes("\`code\`"));
  assert.ok(markdown.includes("\\\\|"));
});
