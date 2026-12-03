#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const Core = require("./bigo-core.js");
const {
  parseCsv,
  validateEvidenceRegister
} = require("./compare-pilot-assessments.js");
const {
  REQUIRED_CANDIDATE_COLUMNS
} = require("./report-pilot-prioritization.js");
const REQUIRED_COMPARISON_COLUMNS = [
  ...REQUIRED_CANDIDATE_COLUMNS,
  "evidence_pack_sha256"
];

const SCORE_KEYS = ["impact", "evidence", "strategicFit", "feasibility", "urgency"];
const SCORE_LABELS = {
  impact: "Impact",
  evidence: "Evidence",
  strategicFit: "Strategic Fit",
  feasibility: "Feasibility",
  urgency: "Urgency"
};
const RATIONALE_KEYS = [
  "impact_basis", "evidence_basis", "strategic_fit_basis",
  "feasibility_basis", "urgency_basis"
];
const REQUIRED_TEXT_FIELDS = [
  "title", "category", "segment", "mechanism", "period", "claim",
  "limitations", "risk_review", "next_test",
  ...RATIONALE_KEYS
];
const VALID_EVIDENCE_GRADES = new Set([
  "A — подтверждено",
  "B — хорошо подтверждено",
  "C — гипотеза",
  "D — неизвестно"
]);
const VALID_RISK_GATES = new Set([
  "Не оценён",
  "Нет критического риска",
  "Критический риск"
]);
const SCOPE_FIELDS = [
  "title", "category", "segment", "mechanism", "period", "scenario_only"
];

function validateAssessorRows(rows, evidenceRows, assessorLabel) {
  const errors = [
    ...validateEvidenceRegister(evidenceRows, "Evidence register"),
    ...validateHeaders(rows, REQUIRED_COMPARISON_COLUMNS, assessorLabel)
  ];
  if (!rows.length) errors.push(assessorLabel + ": at least one opportunity is required.");

  const evidenceIds = new Set(evidenceRows.map(row => String(row.source_id || "").trim()));
  const opportunityIds = new Set();
  const evidencePackHashes = new Set();

  rows.forEach((row, index) => {
    const at = assessorLabel + " row " + (index + 1);
    const rawId = String(row.opportunity_id || "");
    const id = rawId.trim();
    if (!id) {
      errors.push(at + ": opportunity_id is required.");
      return;
    }
    if (rawId !== id) {
      errors.push(at + ": opportunity_id must not contain leading or trailing whitespace.");
    }
    if (opportunityIds.has(id)) errors.push(at + ": duplicate opportunity_id " + id + ".");
    opportunityIds.add(id);

    for (const field of REQUIRED_TEXT_FIELDS) {
      if (!String(row[field] || "").trim()) errors.push(at + ": " + field + " is required.");
    }

    if (!["Да", "Нет"].includes(row.scenario_only)) {
      errors.push(at + ": scenario_only must be Да or Нет.");
    }
    if (!VALID_EVIDENCE_GRADES.has(row.evidence_grade)) {
      errors.push(at + ": evidence_grade must be A/B/C/D.");
    }
    if (!VALID_RISK_GATES.has(row.riskGate)) {
      errors.push(at + ": unknown riskGate.");
    }

    const rawPackHash = String(row.evidence_pack_sha256 || "");
    const packHash = rawPackHash.trim();
    if (rawPackHash !== packHash) {
      errors.push(at + ": evidence_pack_sha256 must not contain surrounding whitespace.");
    }
    if (!/^[a-f0-9]{64}$/.test(packHash)) {
      errors.push(at + ": evidence_pack_sha256 must be a 64-character lowercase SHA-256 hex digest.");
    } else {
      evidencePackHashes.add(packHash);
    }

    for (const key of SCORE_KEYS) {
      const value = Number(row[key]);
      if (!Number.isInteger(value) || value < 1 || value > 5 || row[key] === "") {
        errors.push(at + ": " + key + " must be an integer from 1 to 5.");
      }
    }

    const refs = String(row.source_ids || "").split(";").map(value => value.trim()).filter(Boolean);
    if (!refs.length) errors.push(at + ": source_ids are required.");
    if (new Set(refs).size !== refs.length) errors.push(at + ": duplicate source_ids are not allowed.");
    for (const sourceId of refs) {
      if (!evidenceIds.has(sourceId)) {
        errors.push(at + ": unknown source_id " + sourceId + ".");
      }
    }
  });

  if (evidencePackHashes.size > 1) {
    errors.push(assessorLabel + ": every opportunity row must reference the same evidence pack SHA-256.");
  }

  return errors;
}

function validateHeaders(rows, required, label) {
  const headers = new Set(Object.keys(rows[0] || {}));
  const missing = required.filter(column => !headers.has(column));
  return missing.length ? [label + ": missing columns: " + missing.join(", ")] : [];
}

function sortedSourceIds(value) {
  return String(value || "").split(";").map(item => item.trim()).filter(Boolean).sort();
}

function mean(values) {
  return values.length
    ? Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(2))
    : null;
}

function assignRanks(rows, scoreKey, rankKey) {
  const ranked = rows
    .filter(row => row[scoreKey] !== null)
    .sort((a, b) => b[scoreKey] - a[scoreKey] || a.opportunity_id.localeCompare(b.opportunity_id));

  let priorScore = null;
  let priorRank = null;
  ranked.forEach((row, index) => {
    const rank = row[scoreKey] === priorScore ? priorRank : index + 1;
    row[rankKey] = rank;
    priorScore = row[scoreKey];
    priorRank = rank;
  });
  for (const row of rows) {
    if (row[rankKey] === undefined) row[rankKey] = null;
  }
}

function comparePrioritizationAssessments(assessorA, assessorB, evidenceRows) {
  const errors = [
    ...validateAssessorRows(assessorA, evidenceRows, "Assessor A"),
    ...validateAssessorRows(assessorB, evidenceRows, "Assessor B")
  ];
  if (assessorA.length && assessorB.length) {
    const hashA = new Set(assessorA.map(row => String(row.evidence_pack_sha256 || "").trim()));
    const hashB = new Set(assessorB.map(row => String(row.evidence_pack_sha256 || "").trim()));
    if (hashA.size === 1 && hashB.size === 1 && [...hashA][0] !== [...hashB][0]) {
      errors.push("Assessor A and B must reference the same frozen evidence pack SHA-256.");
    }
  }

  if (errors.length) {
    const error = new Error("Prioritization assessment validation failed:\n- " + errors.join("\n- "));
    error.validationErrors = errors;
    throw error;
  }

  const evidencePackSha256 = String(assessorA[0].evidence_pack_sha256).trim();
  const aById = new Map(assessorA.map(row => [row.opportunity_id, row]));
  const bById = new Map(assessorB.map(row => [row.opportunity_id, row]));
  const aIds = new Set(aById.keys());
  const bIds = new Set(bById.keys());
  const onlyA = [...aIds].filter(id => !bIds.has(id));
  const onlyB = [...bIds].filter(id => !aIds.has(id));
  if (onlyA.length || onlyB.length) {
    const details = [];
    if (onlyA.length) details.push("missing from assessor B: " + onlyA.join(", "));
    if (onlyB.length) details.push("missing from assessor A: " + onlyB.join(", "));
    throw new Error("Opportunity sets must match exactly: " + details.join("; ") + ".");
  }

  const candidates = assessorA.map(a => {
    const b = bById.get(a.opportunity_id);
    const scoreA = Core.scoreOpportunity(a);
    const scoreB = Core.scoreOpportunity(b);
    const criteria = {};
    for (const key of SCORE_KEYS) {
      const aValue = Number(a[key]);
      const bValue = Number(b[key]);
      criteria[key] = {
        assessor_a: aValue,
        assessor_b: bValue,
        absolute_difference: Math.abs(aValue - bValue),
        exact_agreement: aValue === bValue,
        within_one: Math.abs(aValue - bValue) <= 1
      };
    }

    const scopeMismatches = SCOPE_FIELDS.filter(field => String(a[field]) !== String(b[field]));
    return {
      opportunity_id: a.opportunity_id,
      assessor_a_title: a.title,
      assessor_b_title: b.title,
      assessor_a: a,
      assessor_b: b,
      score_a: scoreA.score,
      score_b: scoreB.score,
      status_a: scoreA.status,
      status_b: scoreB.status,
      rank_a: null,
      rank_b: null,
      criteria,
      evidence_agrees: a.evidence_grade === b.evidence_grade,
      sources_agree: JSON.stringify(sortedSourceIds(a.source_ids)) === JSON.stringify(sortedSourceIds(b.source_ids)),
      claim_agrees: a.claim === b.claim,
      limitations_agree: a.limitations === b.limitations,
      risk_gate_agrees: a.riskGate === b.riskGate,
      risk_review_agrees: a.risk_review === b.risk_review,
      scope_mismatches: scopeMismatches
    };
  });

  assignRanks(candidates, "score_a", "rank_a");
  assignRanks(candidates, "score_b", "rank_b");

  const criterionSummary = {};
  for (const key of SCORE_KEYS) {
    const differences = candidates.map(row => row.criteria[key].absolute_difference);
    criterionSummary[key] = {
      exact_agreement: differences.filter(value => value === 0).length,
      within_one: differences.filter(value => value <= 1).length,
      two_or_more: differences.filter(value => value >= 2).length,
      mean_absolute_difference: mean(differences)
    };
  }

  const scorePairs = candidates.filter(row => row.score_a !== null && row.score_b !== null);
  const rankPairs = candidates.filter(row => row.rank_a !== null && row.rank_b !== null);
  const statusCount = (key, fragment) =>
    candidates.filter(row => String(row[key] || "").includes(fragment)).length;
  return {
    opportunity_count: candidates.length,
    evidence_pack_sha256: evidencePackSha256,
    assessor_a_scored_count: candidates.filter(row => row.score_a !== null).length,
    assessor_b_scored_count: candidates.filter(row => row.score_b !== null).length,
    assessor_a_risk_not_assessed_count: statusCount("status_a", "требуется проверка рисков"),
    assessor_b_risk_not_assessed_count: statusCount("status_b", "требуется проверка рисков"),
    assessor_a_critical_block_count: statusCount("status_a", "Заблокировано"),
    assessor_b_critical_block_count: statusCount("status_b", "Заблокировано"),
    both_ranked_count: rankPairs.length,
    score_mean_absolute_difference: mean(scorePairs.map(row => Math.abs(row.score_a - row.score_b))),
    rank_mean_absolute_difference: mean(rankPairs.map(row => Math.abs(row.rank_a - row.rank_b))),
    rank_exact_agreement: rankPairs.filter(row => row.rank_a === row.rank_b).length,
    risk_gate_agreement: candidates.filter(row => row.risk_gate_agrees).length,
    evidence_grade_agreement: candidates.filter(row => row.evidence_agrees).length,
    source_set_agreement: candidates.filter(row => row.sources_agree).length,
    scope_mismatch_count: candidates.filter(row => row.scope_mismatches.length > 0).length,
    claim_agreement: candidates.filter(row => row.claim_agrees).length,
    limitations_agreement: candidates.filter(row => row.limitations_agree).length,
    risk_review_agreement: candidates.filter(row => row.risk_review_agrees).length,
    criteria: criterionSummary,
    candidates,
    weights: Core.PRIORITY_WEIGHTS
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
    .replace(/([*_{}\[\]()!#])/g, "\\$1")
    .replace(new RegExp(String.fromCharCode(96), "g"), "&#96;");
}

function renderMarkdown(report, title = "Сравнение независимых оценок приоритизации") {
  const lines = [
    "# " + mdCell(title),
    "",
    "> Описательное сравнение двух независимых оценок одних и тех же возможностей. Это не статистическая валидация весов.",
    "",
    "## Сводка",
    "",
    "| Показатель | Значение |",
    "|---|---:|",
    "| Возможностей в обеих формах | " + report.opportunity_count + " |",
    "| Frozen evidence pack SHA-256 | " + mdCell(report.evidence_pack_sha256) + " |",
    "| Допущено к ранжированию A | " + report.assessor_a_scored_count + " |",
    "| Допущено к ранжированию B | " + report.assessor_b_scored_count + " |",
    "| Совместно допущено A/B | " + report.both_ranked_count + " |",
    "| Требуется risk review A/B | " + report.assessor_a_risk_not_assessed_count + " / " + report.assessor_b_risk_not_assessed_count + " |",
    "| Критически заблокировано A/B | " + report.assessor_a_critical_block_count + " / " + report.assessor_b_critical_block_count + " |",
    "| Точное совпадение модельного места | " + report.rank_exact_agreement + "/" + report.both_ranked_count + " |",
    "| Средняя абсолютная разница итогового score | " + (report.score_mean_absolute_difference === null ? "—" : report.score_mean_absolute_difference.toFixed(2)) + " |",
    "| Средняя абсолютная разница места | " + (report.rank_mean_absolute_difference === null ? "—" : report.rank_mean_absolute_difference.toFixed(2)) + " |",
    "| Совпадение risk gate | " + report.risk_gate_agreement + "/" + report.opportunity_count + " |",
    "| Совпадение Evidence A/B/C/D | " + report.evidence_grade_agreement + "/" + report.opportunity_count + " |",
    "| Совпадение набора source IDs | " + report.source_set_agreement + "/" + report.opportunity_count + " |",
    "| Совпадение границ возможности | " + (report.opportunity_count - report.scope_mismatch_count) + "/" + report.opportunity_count + " |",
    "| Совпадение формулировки claim | " + report.claim_agreement + "/" + report.opportunity_count + " |",
    "| Совпадение ограничений | " + report.limitations_agreement + "/" + report.opportunity_count + " |",
    "| Совпадение risk review | " + report.risk_review_agreement + "/" + report.opportunity_count + " |",
    "",
    "## Формула и веса",
    "",
    "Score = Impact × " + report.weights.impact.toFixed(2) +
      " + Evidence × " + report.weights.evidence.toFixed(2) +
      " + Strategic Fit × " + report.weights.strategicFit.toFixed(2) +
      " + Feasibility × " + report.weights.feasibility.toFixed(2) +
      " + Urgency × " + report.weights.urgency.toFixed(2) + ".",
    "",
    "Веса взяты из текущего BigoCore без изменений; компаратор не оптимизирует и не подгоняет их.",
    "",
    "## Сравнение пяти критериев",
    "",
    "| Критерий | Точное совпадение | Разница ≤1 | Разница ≥2 | Средняя абсолютная разница |",
    "|---|---:|---:|---:|---:|"
  ];

  for (const key of SCORE_KEYS) {
    const item = report.criteria[key];
    lines.push("| " + [
      SCORE_LABELS[key],
      item.exact_agreement + "/" + report.opportunity_count,
      item.within_one + "/" + report.opportunity_count,
      item.two_or_more + "/" + report.opportunity_count,
      item.mean_absolute_difference === null ? "—" : item.mean_absolute_difference.toFixed(2)
    ].map(mdCell).join(" | ") + " |");
  }

  lines.push(
    "",
    "## Рейтинг и risk gate по возможностям",
    "",
    "| ID | Возможность A/B | Score A | Место A | Risk gate A | Score B | Место B | Risk gate B | Evidence A/B | Источники совпадают | Scope mismatch |",
    "|---|---|---:|---:|---|---:|---:|---|---|---|---|"
  );

  for (const row of report.candidates) {
    lines.push("| " + [
      row.opportunity_id,
      row.assessor_a_title === row.assessor_b_title
        ? row.assessor_a_title
        : row.assessor_a_title + " / " + row.assessor_b_title,
      row.score_a === null ? "—" : row.score_a.toFixed(2),
      row.rank_a === null ? "—" : row.rank_a,
      row.status_a,
      row.score_b === null ? "—" : row.score_b.toFixed(2),
      row.rank_b === null ? "—" : row.rank_b,
      row.status_b,
      row.assessor_a.evidence_grade + " / " + row.assessor_b.evidence_grade,
      row.sources_agree ? "Да" : "Нет",
      row.scope_mismatches.join(", ")
    ].map(mdCell).join(" | ") + " |");
  }

  lines.push("", "## Разбор каждой возможности", "");
  for (const row of report.candidates) {
    lines.push("### " + mdCell(row.opportunity_id) + " — " + mdCell(row.assessor_a_title), "");
    if (row.scope_mismatches.length) {
      lines.push("- **Расхождение границ:** " + mdCell(row.scope_mismatches.join(", ")) +
        ". Сначала согласовать, что оценивалась одна и та же возможность.", "");
    }
    for (const [key, basisKey] of [
      ["impact", "impact_basis"],
      ["evidence", "evidence_basis"],
      ["strategicFit", "strategic_fit_basis"],
      ["feasibility", "feasibility_basis"],
      ["urgency", "urgency_basis"]
    ]) {
      const item = row.criteria[key];
      lines.push("- **" + SCORE_LABELS[key] + " (" + item.assessor_a + "/" + item.assessor_b +
        ", разница " + item.absolute_difference + "):** A: " + mdCell(row.assessor_a[basisKey]) +
        " B: " + mdCell(row.assessor_b[basisKey]));
    }
    lines.push(
      "- **Evidence A/B:** " + mdCell(row.assessor_a.evidence_grade) + " / " + mdCell(row.assessor_b.evidence_grade),
      "- **Claim A/B:** " + mdCell(row.assessor_a.claim) + " / " + mdCell(row.assessor_b.claim),
      "- **Источники A/B:** " + mdCell(row.assessor_a.source_ids) + " / " + mdCell(row.assessor_b.source_ids),
      "- **Risk gate A/B:** " + mdCell(row.assessor_a.riskGate) + " / " + mdCell(row.assessor_b.riskGate),
      "- **Risk review A/B:** " + mdCell(row.assessor_a.risk_review) + " / " + mdCell(row.assessor_b.risk_review),
      "- **Следующий тест A/B:** " + mdCell(row.assessor_a.next_test) + " / " + mdCell(row.assessor_b.next_test),
      ""
    );
  }

  lines.push(
    "## Ограничения интерпретации",
    "",
    "- Показатели описательные. Не рассчитывать kappa/alpha/ICC на малом и неоднородном наборе возможностей.",
    "- Возможности в одном кейсе не являются независимыми наблюдениями; критерии внутри одной возможности также связаны.",
    "- Рейтинг рассчитывается существующей функцией BI&GO и текущими весами; этот отчёт не валидирует веса и не доказывает прогностическую силу score.",
    "- Критический риск блокирует числовое ранжирование; score не заменяет отдельное решение владельца бизнеса.",
    "- Различие в claim, источниках или границах возможности нужно обсудить до вывода о согласии оценщиков.",
    "- Owner priority и решение собственника хранятся отдельно от форм независимых оценщиков.",
    ""
  );
  return lines.join("\n");
}

function main(argv = process.argv.slice(2)) {
  if (argv.length < 3 || argv.length > 4) {
    console.error("Usage: node tools/compare-pilot-prioritization.js <assessor-a.csv> <assessor-b.csv> <evidence-register.csv> [report.md]");
    return 2;
  }

  try {
    const [fileA, fileB, evidenceFile, output] = argv;
    const rowsA = parseCsv(fs.readFileSync(fileA, "utf8"));
    const rowsB = parseCsv(fs.readFileSync(fileB, "utf8"));
    const evidence = parseCsv(fs.readFileSync(evidenceFile, "utf8"));
    const report = comparePrioritizationAssessments(rowsA, rowsB, evidence);
    const markdown = renderMarkdown(report);

    if (output) {
      fs.writeFileSync(output, markdown, "utf8");
      console.log("Prioritization comparison report written to " + path.resolve(output));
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
  SCORE_KEYS,
  SCORE_LABELS,
  REQUIRED_COMPARISON_COLUMNS,
  validateAssessorRows,
  comparePrioritizationAssessments,
  renderMarkdown,
  main
};
