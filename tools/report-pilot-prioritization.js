#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const Core = require("./bigo-core.js");
const {
  parseCsv,
  validateEvidenceRegister
} = require("./compare-pilot-assessments.js");

const REQUIRED_CANDIDATE_COLUMNS = [
  "opportunity_id", "title", "category", "segment", "mechanism",
  "source_ids", "period", "claim", "evidence_grade", "limitations",
  "impact", "evidence", "strategicFit", "feasibility", "urgency",
  "impact_basis", "evidence_basis", "strategic_fit_basis", "feasibility_basis", "urgency_basis",
  "riskGate", "risk_review", "scenario_only", "next_test"
];
const REQUIRED_DECISION_COLUMNS = [
  "opportunity_id", "owner_priority", "decision", "scenario_owner", "decision_date",
  "decision_reason", "conditions", "next_review"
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
const SCORE_KEYS = ["impact", "evidence", "strategicFit", "feasibility", "urgency"];

function validateHeaders(rows, required, label) {
  const headers = new Set(Object.keys(rows[0] || {}));
  const missing = required.filter(column => !headers.has(column));
  return missing.length ? [label + ": missing columns: " + missing.join(", ")] : [];
}

function validatePrioritizationInputs(candidates, decisions, evidenceRows) {
  const errors = [
    ...validateEvidenceRegister(evidenceRows, "Evidence register"),
    ...validateHeaders(candidates, REQUIRED_CANDIDATE_COLUMNS, "Opportunities"),
    ...validateHeaders(decisions, REQUIRED_DECISION_COLUMNS, "Owner decisions")
  ];
  if (!candidates.length) errors.push("At least one opportunity is required.");
  if (!decisions.length) errors.push("At least one owner decision is required.");

  const evidenceIds = new Set(evidenceRows.map(row => String(row.source_id || "").trim()));
  const candidateIds = new Set();
  const decisionIds = new Set();
  const ownerPriorityRanks = new Set();

  candidates.forEach((row, index) => {
    const at = "Opportunity row " + (index + 1);
    const id = String(row.opportunity_id || "").trim();
    if (!id) {
      errors.push(at + ": opportunity_id is required.");
      return;
    }
    if (candidateIds.has(id)) errors.push(at + ": duplicate opportunity_id " + id + ".");
    candidateIds.add(id);

    for (const field of ["title", "category", "segment", "mechanism", "period", "claim",
      "limitations", "impact_basis", "evidence_basis", "strategic_fit_basis",
      "feasibility_basis", "urgency_basis", "risk_review", "next_test"]) {
      if (!String(row[field] || "").trim()) errors.push(at + ": " + field + " is required.");
    }

    if (!VALID_EVIDENCE_GRADES.has(row.evidence_grade)) {
      errors.push(at + ": evidence_grade must be A/B/C/D.");
    }
    if (!VALID_RISK_GATES.has(row.riskGate)) {
      errors.push(at + ": unknown riskGate.");
    }
    if (!["Да", "Нет"].includes(row.scenario_only)) {
      errors.push(at + ": scenario_only must be Да or Нет.");
    }

    for (const key of SCORE_KEYS) {
      const value = Number(row[key]);
      if (!Number.isInteger(value) || value < 1 || value > 5 || row[key] === "") {
        errors.push(at + ": " + key + " must be an integer from 1 to 5.");
      }
    }

    const refs = String(row.source_ids || "").split(";").map(x => x.trim()).filter(Boolean);
    if (!refs.length) errors.push(at + ": source_ids are required.");
    for (const sourceId of refs) {
      if (!evidenceIds.has(sourceId)) {
        errors.push(at + ": unknown source_id " + sourceId + ".");
      }
    }
  });

  decisions.forEach((row, index) => {
    const at = "Owner decision row " + (index + 1);
    const id = String(row.opportunity_id || "").trim();
    if (!id) {
      errors.push(at + ": opportunity_id is required.");
      return;
    }
    if (decisionIds.has(id)) errors.push(at + ": duplicate decision for " + id + ".");
    decisionIds.add(id);
    if (!candidateIds.has(id)) errors.push(at + ": unknown opportunity_id " + id + ".");
    const ownerPriority = String(row.owner_priority || "").trim();
    if (ownerPriority) {
      const rank = Number(ownerPriority);
      if (!Number.isInteger(rank) || rank < 1) {
        errors.push(at + ": owner_priority must be a positive integer or blank.");
      } else if (ownerPriorityRanks.has(rank)) {
        errors.push(at + ": duplicate owner_priority " + rank + ".");
      } else {
        ownerPriorityRanks.add(rank);
      }
    }
    for (const field of ["decision", "scenario_owner", "decision_date", "decision_reason", "next_review"]) {
      if (!String(row[field] || "").trim()) errors.push(at + ": " + field + " is required.");
    }
  });

  for (const id of candidateIds) {
    if (!decisionIds.has(id)) errors.push("Missing owner decision for " + id + ".");
  }

  return errors;
}

function evaluatePrioritization(candidates, decisions, evidenceRows) {
  const errors = validatePrioritizationInputs(candidates, decisions, evidenceRows);
  if (errors.length) {
    const error = new Error("Prioritization validation failed:\n- " + errors.join("\n- "));
    error.validationErrors = errors;
    throw error;
  }

  const decisionById = new Map(decisions.map(row => [row.opportunity_id, row]));
  const evaluated = candidates.map(row => {
    const score = Core.scoreOpportunity(row);
    return {
      ...row,
      score: score.score,
      status: score.status,
      missing: score.missing,
      decisionRecord: decisionById.get(row.opportunity_id)
    };
  });

  const ranked = evaluated
    .filter(row => row.score !== null)
    .sort((a, b) => b.score - a.score || a.opportunity_id.localeCompare(b.opportunity_id));

  ranked.forEach((row, index) => {
    row.model_rank = index + 1;
  });
  for (const row of evaluated) {
    if (row.model_rank === undefined) row.model_rank = null;
  }

  return {
    candidates: evaluated,
    ranked,
    summary: {
      total: evaluated.length,
      scored: ranked.length,
      riskNotAssessed: evaluated.filter(row => row.status.includes("проверка рисков")).length,
      riskBlocked: evaluated.filter(row => row.status.includes("Заблокировано")).length
    },
    weights: Core.PRIORITY_WEIGHTS
  };
}

function md(value) {
  return String(value === undefined || value === null || value === "" ? "—" : value)
    .replace(/\r?\n/g, " ")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/([\x60*_{}\[\]()!#])/g, "\\$1");
}

function renderMarkdown(report, options = {}) {
  const synthetic = Boolean(options.synthetic);
  const title = options.title || (synthetic
    ? "Синтетическая приоритизация возможностей P-001"
    : "Отчёт приоритизации возможностей");
  const headerNote = synthetic
    ? "> Синтетический учебный сценарий. Решение «собственника» смоделировано и не является реальным управленческим решением."
    : "> Отчёт сформирован по переданным CSV. Score является вспомогательной оценкой и не заменяет проверку владельцем бизнеса.";
  const lines = [
    "# " + md(title),
    "",
    headerNote,
    "",
    "## Сводка",
    "",
    "| Показатель | Значение |",
    "|---|---:|",
    "| Всего кандидатов | " + report.summary.total + " |",
    "| Допущено к числовому сравнению | " + report.summary.scored + " |",
    "| Risk gate не завершён | " + report.summary.riskNotAssessed + " |",
    "| Заблокировано критическим риском | " + report.summary.riskBlocked + " |",
    "",
    "## Формула и рейтинг",
    "",
    "Score = 0.30 × Impact + 0.25 × Evidence + 0.20 × Strategic Fit + 0.15 × Feasibility + 0.10 × Urgency.",
    "",
    "Веса взяты из текущего BI&GO Workbench без изменений. Score — только screening, не автоматическое решение.",
    "",
    "| Место | ID | Возможность | I | E score | S | F | U | Score | Evidence A/B/C/D | Источники | Риск-шлюз | Тип записи |",
    "|---:|---|---|---:|---:|---:|---:|---:|---:|---|---|---|---|"
  ];

  for (const row of report.ranked) {
    lines.push("| " + [
      row.model_rank, row.opportunity_id, row.title,
      row.impact, row.evidence, row.strategicFit, row.feasibility, row.urgency,
      row.score.toFixed(2), row.evidence_grade, row.source_ids, row.riskGate,
      row.scenario_only === "Да"
        ? (synthetic ? "Стресс-тест, не факт P-001" : "Сценарий, не наблюдавшийся факт")
        : "Кандидат"
    ].map(md).join(" | ") + " |");
  }

  lines.push("", "## Обоснование пяти оценок", "");
  for (const row of report.candidates) {
    lines.push("### " + md(row.opportunity_id) + " — " + md(row.title), "");
    for (const [basisKey, scoreKey, label] of [
      ["impact_basis", "impact", "Impact"],
      ["evidence_basis", "evidence", "Evidence score"],
      ["strategic_fit_basis", "strategicFit", "Strategic fit"],
      ["feasibility_basis", "feasibility", "Feasibility"],
      ["urgency_basis", "urgency", "Urgency"]
    ]) {
      lines.push("- **" + label + " (" + md(row[scoreKey]) + "/5):** " + md(row[basisKey]));
    }
    lines.push("");
  }

  lines.push(
    "",
    "## Кандидаты, не допущенные к ранжированию",
    "",
    "| ID | Возможность | Тип записи | Статус | Риск-шлюз | Основание проверки | Следующая проверка |",
    "|---|---|---|---|---|---|---|"
  );

  for (const row of report.candidates.filter(item => item.score === null)) {
    lines.push("| " + [
      row.opportunity_id, row.title,
      row.scenario_only === "Да"
        ? (synthetic ? "Стресс-тест, не факт P-001" : "Сценарий, не наблюдавшийся факт")
        : "Кандидат",
      row.status, row.riskGate, row.risk_review, row.next_test
    ].map(md).join(" | ") + " |");
  }

  lines.push(
    "",
    synthetic ? "## Синтетический журнал решений" : "## Журнал решений собственника",
    "",
    "| ID | Место по score | Owner priority | Решение | Роль, принявшая решение | Дата | Причина | Следующий review |",
    "|---|---:|---:|---|---|---|---|---|"
  );

  for (const row of report.candidates) {
    const decision = row.decisionRecord;
    lines.push("| " + [
      row.opportunity_id,
      row.model_rank === null ? "—" : row.model_rank,
      decision.owner_priority || "—",
      decision.decision,
      decision.scenario_owner,
      decision.decision_date,
      decision.decision_reason,
      decision.next_review
    ].map(md).join(" | ") + " |");
  }

  const ownerFirst = report.candidates.find(row =>
    String(row.decisionRecord.owner_priority || "").trim() === "1"
  );
  const modelLeader = report.ranked[0];
  if (ownerFirst && modelLeader) {
    const isDifferent = ownerFirst.opportunity_id !== modelLeader.opportunity_id;
    const comparison = ownerFirst.score === null
      ? "кандидат не имеет числового score из-за статуса risk gate"
      : "его score " + ownerFirst.score.toFixed(2) + ", место модели " + md(ownerFirst.model_rank) +
        "; разница с лидером " + (modelLeader.score - ownerFirst.score).toFixed(2);
    lines.push(
      "",
      "## Где решение отличается от числового рейтинга",
      "",
      isDifferent
        ? (synthetic ? "Синтетический собственник назначил **" : "Собственник назначил **") +
          md(ownerFirst.opportunity_id) +
          "** owner_priority=1, тогда как лидер screening score — **" + md(modelLeader.opportunity_id) +
          "**. У выбранного кандидата " + comparison +
          ". Это может быть обосновано ликвидностью, обязательствами, зависимостями, ресурсным конфликтом или размером первого шага; основание должно быть явно записано в журнале решения."
        : "Owner priority=1 совпадает с лидером screening score **" + md(modelLeader.opportunity_id) + "**.",
      "",
      "Не изменять оценки задним числом ради совпадения рейтинга и решения. Score и управленческий выбор остаются двумя отдельными записями."
    );
  }

  lines.push("", "## Ограничения", "");
  if (synthetic) {
    lines.push(
      "- P-001 полностью синтетический; все числа вымышлены.",
      "- Журнал решений отражает сценарную роль собственника, а не реального человека.",
      "- Шесть кандидатов недостаточны для статистической валидации весов.",
      "- Весовые коэффициенты не менялись.",
      "- OP-106 помечен как стресс-тест risk gate; он не описывает реальную практику или предложение P-001.",
      "- Score не следует трактовать как прогноз доходности или вероятность успеха."
    );
  } else {
    lines.push(
      "- Отчёт отражает только переданные CSV и не подтверждает полноту или независимую достоверность исходных данных.",
      "- Полномочия лица, указанного в журнале решений, должны быть проверены отдельно.",
      "- Risk gate фиксирует результат проверки в заданном периметре, но не заменяет юридическое, privacy, security или safety разрешение.",
      "- Score не является валидированным прогнозом доходности, вероятности успеха или ROI.",
      "- Фактические baseline/actual, устойчивость и причинная атрибуция требуют отдельного последующего измерения."
    );
  }
  lines.push("");

  return lines.join("\n");
}

function main(argv = process.argv.slice(2)) {
  const flags = argv.filter(value => value.startsWith("--"));
  const files = argv.filter(value => !value.startsWith("--"));
  if (files.length < 3 || files.length > 4 ||
    flags.length > 1 || flags.some(flag => flag !== "--synthetic")) {
    console.error("Usage: node tools/report-pilot-prioritization.js <opportunities.csv> <evidence-register.csv> <owner-decisions.csv> [report.md] [--synthetic]");
    return 2;
  }

  try {
    const [opportunitiesFile, evidenceFile, decisionsFile, output] = files;
    const opportunities = parseCsv(fs.readFileSync(opportunitiesFile, "utf8"));
    const evidence = parseCsv(fs.readFileSync(evidenceFile, "utf8"));
    const decisions = parseCsv(fs.readFileSync(decisionsFile, "utf8"));
    const report = evaluatePrioritization(opportunities, decisions, evidence);
    const markdown = renderMarkdown(report, { synthetic: flags.includes("--synthetic") });

    if (output) {
      fs.writeFileSync(output, markdown, "utf8");
      console.log("Prioritization report written to " + path.resolve(output));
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
  REQUIRED_CANDIDATE_COLUMNS,
  REQUIRED_DECISION_COLUMNS,
  validatePrioritizationInputs,
  evaluatePrioritization,
  renderMarkdown,
  main
};
