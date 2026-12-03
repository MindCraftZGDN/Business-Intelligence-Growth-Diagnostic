#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const REQUIRED_COLUMNS = [
  "area_id", "area", "applicability", "na_reason", "maturity_score",
  "evidence_grade", "claim", "source_ids", "period", "limitations",
  "confidence", "next_check"
];

const AREA_LABELS = {
  D01: "Стратегия и бизнес-модель",
  D02: "Рынок, клиенты и конкуренты",
  D03: "Продукт и услуга",
  D04: "Финансы и экономика",
  D05: "Маркетинг, продажи и клиентский путь",
  D06: "Операции и цепочка поставок",
  D07: "Команда, управление и культура",
  D08: "Технологии, данные и кибербезопасность",
  D09: "Риски, право и соответствие требованиям"
};
const AREA_IDS = Object.keys(AREA_LABELS);
const APPLICABILITY = new Set(["Применима", "Не применима"]);
const EVIDENCE = new Set(["A", "B", "C", "D"]);
const CONFIDENCE = new Set(["Низкая", "Средняя", "Высокая"]);

function parseCsv(text) {
  if (typeof text !== "string") throw new TypeError("CSV content must be a string.");
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];

    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"' && field.length === 0) {
      quoted = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      row.push(field);
      field = "";
      if (row.some(value => value.trim() !== "")) rows.push(row);
      row = [];
      if (char === "\r" && text[i + 1] === "\n") i += 1;
    } else {
      field += char;
    }
  }

  if (quoted) throw new Error("CSV contains an unterminated quoted field.");
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some(value => value.trim() !== "")) rows.push(row);
  }

  if (rows.length === 0) throw new Error("CSV is empty.");
  const headers = rows.shift().map((value, index) => {
    const normalized = value.replace(/^\uFEFF/, "").trim();
    if (!normalized) throw new Error("CSV header at column " + (index + 1) + " is empty.");
    return normalized;
  });
  if (new Set(headers).size !== headers.length) throw new Error("CSV contains duplicate column names.");

  return rows.map((values, index) => {
    if (values.length !== headers.length) {
      throw new Error("CSV row " + (index + 2) + " has " + values.length +
        " columns; expected " + headers.length + ".");
    }
    return Object.fromEntries(headers.map((header, column) => [header, values[column].trim()]));
  });
}

function validateAssessment(rows, label = "assessment") {
  const errors = [];
  if (!Array.isArray(rows)) return ["Assessment rows must be an array."];
  if (rows.length !== AREA_IDS.length) {
    errors.push(label + ": expected exactly " + AREA_IDS.length + " diagnostic areas; found " + rows.length + ".");
  }

  const seen = new Set();
  rows.forEach((row, index) => {
    const at = label + " row " + (index + 1);
    const id = row.area_id;
    if (!AREA_LABELS[id]) {
      errors.push(at + ": unknown area_id " + JSON.stringify(id) + ".");
      return;
    }
    if (seen.has(id)) errors.push(at + ": duplicate area_id " + id + ".");
    seen.add(id);

    if (row.area !== AREA_LABELS[id]) {
      errors.push(at + ": area label does not match " + id + ".");
    }
    if (!APPLICABILITY.has(row.applicability)) {
      errors.push(at + ": applicability must be Применима or Не применима.");
    }
    if (!EVIDENCE.has(row.evidence_grade)) {
      errors.push(at + ": evidence_grade must be A, B, C or D.");
    }
    if (!CONFIDENCE.has(row.confidence)) {
      errors.push(at + ": confidence must be Низкая, Средняя or Высокая.");
    }

    const scoreText = row.maturity_score;
    const scoreMissing = scoreText === undefined || scoreText === "";
    const score = scoreMissing ? null : Number(scoreText);
    if (!scoreMissing && (!Number.isInteger(score) || score < 1 || score > 5)) {
      errors.push(at + ": maturity_score must be blank or an integer from 1 to 5.");
    }
    if (row.applicability === "Не применима") {
      if (!scoreMissing) errors.push(at + ": a non-applicable area must not have a maturity score.");
      if (!row.na_reason) errors.push(at + ": na_reason is required when an area is not applicable.");
    } else if (row.na_reason) {
      errors.push(at + ": na_reason must be blank for an applicable area.");
    }

    if (row.evidence_grade === "D" && !scoreMissing) {
      errors.push(at + ": evidence grade D (unknown) cannot support a maturity score.");
    }
    if (!row.claim) errors.push(at + ": claim is required.");
    if (!row.period) errors.push(at + ": period is required.");
    if (row.evidence_grade !== "D" && !row.source_ids) {
      errors.push(at + ": source_ids are required for evidence grades A, B and C.");
    }
    if (row.applicability === "Применима" &&
      (scoreMissing || row.evidence_grade === "C" || row.evidence_grade === "D") && !row.next_check) {
      errors.push(at + ": next_check is required for an unscored or weakly evidenced applicable area.");
    }
  });

  for (const id of AREA_IDS) {
    if (!seen.has(id)) errors.push(label + ": missing area_id " + id + ".");
  }
  return errors;
}

function validateEvidenceRegister(rows, label = "evidence register") {
  const errors = [];
  if (!Array.isArray(rows) || rows.length === 0) {
    return [label + ": at least one evidence source is required."];
  }
  const seen = new Set();
  rows.forEach((row, index) => {
    const at = label + " row " + (index + 1);
    const id = String(row.source_id || "").trim();
    if (!id) {
      errors.push(at + ": source_id is required.");
      return;
    }
    if (seen.has(id)) errors.push(at + ": duplicate source_id " + id + ".");
    seen.add(id);
    for (const field of ["title", "period", "limitations"]) {
      if (!String(row[field] || "").trim()) {
        errors.push(at + ": " + field + " is required.");
      }
    }
  });
  return errors;
}

function validateSourceReferences(assessments, evidenceRows, label = "assessment") {
  const known = new Set(evidenceRows.map(row => String(row.source_id || "").trim()));
  const errors = [];
  assessments.forEach((row, index) => {
    const ids = String(row.source_ids || "").split(";").map(value => value.trim()).filter(Boolean);
    for (const id of ids) {
      if (!known.has(id)) {
        errors.push(label + " " + row.area_id + ": unknown source_id " + id + ".");
      }
    }
  });
  return errors;
}

function indexByArea(rows) {
  return new Map(rows.map(row => [row.area_id, row]));
}

function compareAssessments(assessorA, assessorB) {
  const errors = [
    ...validateAssessment(assessorA, "Assessor A"),
    ...validateAssessment(assessorB, "Assessor B")
  ];
  if (errors.length) {
    const error = new Error("Assessment validation failed:\n- " + errors.join("\n- "));
    error.validationErrors = errors;
    throw error;
  }

  const aById = indexByArea(assessorA);
  const bById = indexByArea(assessorB);
  const domains = AREA_IDS.map(areaId => {
    const a = aById.get(areaId);
    const b = bById.get(areaId);
    const aScore = a.maturity_score === "" ? null : Number(a.maturity_score);
    const bScore = b.maturity_score === "" ? null : Number(b.maturity_score);
    const bothScored = aScore !== null && bScore !== null;
    const oneMissing = (aScore === null) !== (bScore === null);
    const difference = bothScored ? Math.abs(aScore - bScore) : null;

    return {
      area_id: areaId,
      area: AREA_LABELS[areaId],
      applicability_agrees: a.applicability === b.applicability,
      assessor_a_applicability: a.applicability,
      assessor_b_applicability: b.applicability,
      assessor_a_score: aScore,
      assessor_b_score: bScore,
      score_difference: difference,
      score_exact: bothScored && difference === 0,
      score_within_one: bothScored && difference <= 1,
      score_two_or_more: bothScored && difference >= 2,
      score_missing_mismatch: oneMissing,
      assessor_a_evidence: a.evidence_grade,
      assessor_b_evidence: b.evidence_grade,
      evidence_agrees: a.evidence_grade === b.evidence_grade,
      assessor_a_sources: a.source_ids,
      assessor_b_sources: b.source_ids,
      assessor_a_claim: a.claim,
      assessor_b_claim: b.claim,
      assessor_a_next_check: a.next_check,
      assessor_b_next_check: b.next_check
    };
  });

  const scoredPairs = domains.filter(row => row.assessor_a_score !== null && row.assessor_b_score !== null);
  const evidencePairs = domains.filter(row => row.assessor_a_evidence && row.assessor_b_evidence);
  const applicationPairs = domains;
  const count = predicate => domains.filter(predicate).length;

  return {
    area_count: domains.length,
    applicability_agreement: count(row => row.applicability_agrees),
    maturity_scored_pairs: scoredPairs.length,
    maturity_exact_agreement: count(row => row.score_exact),
    maturity_within_one: count(row => row.score_within_one),
    maturity_two_or_more: count(row => row.score_two_or_more),
    maturity_missing_mismatch: count(row => row.score_missing_mismatch),
    evidence_pairs: evidencePairs.length,
    evidence_exact_agreement: count(row => row.evidence_agrees),
    domains,
    limitations: [
      "Это описательная сводка одного синтетического учебного кейса, а не оценка валидности BI&GO.",
      "Девять областей одной компании не являются достаточной выборкой независимых наблюдений для статистического вывода.",
      "Не рассчитывается общий средний балл зрелости: области не усредняются и не взаимно компенсируют друг друга.",
      "Не рассчитываются kappa/alpha/ICC: для этого нужны заранее выбранная статистическая модель, подходящий дизайн и достаточная выборка."
    ]
  };
}

function mdCell(value) {
  return String(value === null || value === undefined || value === "" ? "—" : value)
    .replace(/\r?\n/g, " ")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/([`*_{}\[\]()!#])/g, "\\$1");
}

function renderMarkdown(report, title = "Сравнение независимых диагностических оценок") {
  const pct = (value, total) => total ? (100 * value / total).toFixed(1) + "%" : "—";
  const lines = [
    "# " + mdCell(title),
    "",
    "## Сводка",
    "",
    "| Показатель | Результат | Доля |",
    "|---|---:|---:|",
    "| Согласие по применимости | " + report.applicability_agreement + "/" + report.area_count + " | " + pct(report.applicability_agreement, report.area_count) + " |",
    "| Парные оценки зрелости | " + report.maturity_scored_pairs + "/" + report.area_count + " | — |",
    "| Точное совпадение зрелости | " + report.maturity_exact_agreement + "/" + report.maturity_scored_pairs + " | " + pct(report.maturity_exact_agreement, report.maturity_scored_pairs) + " |",
    "| Разница не более одного уровня | " + report.maturity_within_one + "/" + report.maturity_scored_pairs + " | " + pct(report.maturity_within_one, report.maturity_scored_pairs) + " |",
    "| Разница два и более уровня | " + report.maturity_two_or_more + "/" + report.maturity_scored_pairs + " | " + pct(report.maturity_two_or_more, report.maturity_scored_pairs) + " |",
    "| Оценка есть только у одного диагноста | " + report.maturity_missing_mismatch + "/" + report.area_count + " | " + pct(report.maturity_missing_mismatch, report.area_count) + " |",
    "| Совпадение A/B/C/D | " + report.evidence_exact_agreement + "/" + report.evidence_pairs + " | " + pct(report.evidence_exact_agreement, report.evidence_pairs) + " |",
    "",
    "## Разбор по областям",
    "",
    "| ID | Область | A | B | Разница | Доказательства A/B | Совпадение применимости |",
    "|---|---|---:|---:|---:|---|---|"
  ];

  for (const row of report.domains) {
    lines.push("| " + [
      row.area_id,
      row.area,
      row.assessor_a_score === null ? "—" : row.assessor_a_score,
      row.assessor_b_score === null ? "—" : row.assessor_b_score,
      row.score_difference === null ? "—" : row.score_difference,
      row.assessor_a_evidence + "/" + row.assessor_b_evidence + (row.evidence_agrees ? " ✓" : " !"),
      row.applicability_agrees ? "Да" : "Нет"
    ].map(mdCell).join(" | ") + " |");
  }

  lines.push("", "## Расхождения, требующие фасилитации", "");
  const disagreements = report.domains.filter(row =>
    !row.applicability_agrees || row.score_missing_mismatch ||
    row.score_two_or_more || (row.score_difference !== null && row.score_difference === 1) ||
    !row.evidence_agrees
  );

  if (!disagreements.length) {
    lines.push("По формальным полям расхождений не обнаружено. Содержательные утверждения и источники всё равно нужно проверить.");
  } else {
    for (const row of disagreements) {
      lines.push("### " + mdCell(row.area_id) + " — " + mdCell(row.area), "");
      lines.push("- Балл A/B: " + mdCell(row.assessor_a_score) + " / " + mdCell(row.assessor_b_score) +
        "; разница: " + mdCell(row.score_difference) + ".");
      lines.push("- Уровень доказанности A/B: " + mdCell(row.assessor_a_evidence) + " / " + mdCell(row.assessor_b_evidence) + ".");
      lines.push("- Утверждение A: " + mdCell(row.assessor_a_claim));
      lines.push("- Утверждение B: " + mdCell(row.assessor_b_claim));
      lines.push("- Источники A/B: " + mdCell(row.assessor_a_sources) + " / " + mdCell(row.assessor_b_sources) + ".");
      lines.push("- Следующая проверка A/B: " + mdCell(row.assessor_a_next_check) + " / " + mdCell(row.assessor_b_next_check) + ".", "");
    }
  }

  lines.push("## Ограничения интерпретации", "");
  for (const limitation of report.limitations) lines.push("- " + mdCell(limitation));
  lines.push("");
  return lines.join("\n");
}

function main(argv = process.argv.slice(2)) {
  if (argv.length < 3 || argv.length > 4) {
    console.error("Usage: node tools/compare-pilot-assessments.js <assessor-a.csv> <assessor-b.csv> <evidence-register.csv> [report.md]");
    return 2;
  }

  try {
    const [fileA, fileB, evidenceFile, output] = argv;
    const rowsA = parseCsv(fs.readFileSync(fileA, "utf8"));
    const rowsB = parseCsv(fs.readFileSync(fileB, "utf8"));
    const evidenceRows = parseCsv(fs.readFileSync(evidenceFile, "utf8"));
    for (const [file, rows, required] of [
      [fileA, rowsA, REQUIRED_COLUMNS],
      [fileB, rowsB, REQUIRED_COLUMNS],
      [evidenceFile, evidenceRows, ["source_id", "title", "period", "limitations"]]
    ]) {
      const headers = new Set(Object.keys(rows[0] || {}));
      const missing = required.filter(column => !headers.has(column));
      if (missing.length) throw new Error(file + ": missing columns: " + missing.join(", "));
    }

    const evidenceErrors = [
      ...validateEvidenceRegister(evidenceRows, "Evidence register"),
      ...validateSourceReferences(rowsA, evidenceRows, "Assessor A"),
      ...validateSourceReferences(rowsB, evidenceRows, "Assessor B")
    ];
    if (evidenceErrors.length) {
      throw new Error("Evidence validation failed:\n- " + evidenceErrors.join("\n- "));
    }

    const report = compareAssessments(rowsA, rowsB);
    const markdown = renderMarkdown(report);
    if (output) {
      fs.writeFileSync(output, markdown, "utf8");
      console.log("Comparison report written to " + path.resolve(output));
    } else {
      process.stdout.write(markdown);
    }
    return 0;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}

if (require.main === module) {
  process.exitCode = main();
}

module.exports = {
  REQUIRED_COLUMNS,
  AREA_LABELS,
  AREA_IDS,
  parseCsv,
  validateAssessment,
  validateEvidenceRegister,
  validateSourceReferences,
  compareAssessments,
  renderMarkdown,
  main
};
