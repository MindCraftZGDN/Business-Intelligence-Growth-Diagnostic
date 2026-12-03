#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const {
  parseCsv
} = require("./compare-pilot-assessments.js");
const {
  safeResolve,
  normalizeRelativePath,
  hashFile,
  readStableFile,
  verifyManifest
} = require("./pilot-evidence-manifest.js");

const REQUIRED_COLUMNS = [
  "pilot_id",
  "round_id",
  "methodology_version",
  "reviewer_slot",
  "assessor_id",
  "assessor_role",
  "competence_confirmed",
  "conflict_disclosed",
  "conflict_review_status",
  "prior_involvement_disclosed",
  "prior_involvement_review_status",
  "independence_approved",
  "independence_review_ref",
  "evidence_manifest_sha256",
  "manifest_verified",
  "manifest_verified_at_utc",
  "instructions_sha256",
  "assessment_file",
  "assessment_sha256",
  "submitted_at_utc",
  "coordinator_received_at_utc",
  "other_form_seen_before_submission",
  "discussion_before_submission"
];

const YES = "Да";
const NO = "Нет";
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const CONFLICT_STATUSES = new Set(["Нет конфликта", "Смягчён", "Не допускается"]);
const PRIOR_INVOLVEMENT_STATUSES = new Set([
  "Нет прежней вовлечённости",
  "Вовлечённость компенсирована",
  "Не допускается"
]);

function validateHeaders(rows) {
  const headers = new Set(Object.keys(rows[0] || {}));
  return REQUIRED_COLUMNS.filter(column => !headers.has(column));
}

function isUtcTimestamp(value) {
  if (typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
    return false;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function pathKey(value) {
  return String(value || "").replace(/\\/g, "/").normalize("NFC").toLowerCase();
}

function validateCustodyRows(rows) {
  const errors = [];
  if (!Array.isArray(rows)) return ["Реестр передачи должен быть массивом строк."];
  if (rows.length !== 2) {
    errors.push("Для двойного пилота ожидаются ровно две записи — оценщик A и оценщик B; найдено: " + rows.length + ".");
  }
  if (!rows.length) return errors;

  const pilotIds = new Set();
  const roundIds = new Set();
  const methodologyVersions = new Set();
  const slots = new Set();
  const assessorIds = new Set();
  const assessmentFiles = new Set();

  rows.forEach((row, index) => {
    const at = "Строка " + (index + 1);
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      errors.push(at + ": ожидается объект.");
      return;
    }

    for (const field of REQUIRED_COLUMNS) {
      if (typeof row[field] !== "string" || !row[field].trim()) {
        errors.push(at + ": поле " + field + " обязательно.");
      }
    }

    if (!["A", "B"].includes(row.reviewer_slot)) {
      errors.push(at + ": reviewer_slot должен быть A или B.");
    }
    if (row.reviewer_slot && slots.has(row.reviewer_slot)) {
      errors.push(at + ": повторяется reviewer_slot " + row.reviewer_slot + ".");
    }
    slots.add(row.reviewer_slot);

    for (const [field, set, label] of [
      ["pilot_id", pilotIds, "pilot_id"],
      ["round_id", roundIds, "round_id"],
      ["methodology_version", methodologyVersions, "methodology_version"]
    ]) {
      if (row[field]) set.add(row[field]);
    }

    if (row.assessor_id && assessorIds.has(row.assessor_id)) {
      errors.push(at + ": assessor_id должен быть уникальным для каждого оценщика.");
    }
    assessorIds.add(row.assessor_id);

    const fileKey = row.assessment_file ? pathKey(row.assessment_file) : "";
    if (fileKey && assessmentFiles.has(fileKey)) {
      errors.push(at + ": оценщики должны сдавать разные файлы форм.");
    }
    if (fileKey) assessmentFiles.add(fileKey);

    if (row.competence_confirmed !== YES) {
      errors.push(at + ": компетенция оценщика должна быть подтверждена.");
    }
    if (row.conflict_disclosed !== YES) {
      errors.push(at + ": раскрытие конфликта интересов должно быть зафиксировано.");
    }
    if (!CONFLICT_STATUSES.has(row.conflict_review_status)) {
      errors.push(at + ": некорректный статус проверки конфликта интересов.");
    } else if (row.conflict_review_status === "Не допускается") {
      errors.push(at + ": конфликт интересов не допускает независимое оценивание.");
    }
    if (row.prior_involvement_disclosed !== YES) {
      errors.push(at + ": предыдущая вовлечённость должна быть раскрыта.");
    }
    if (!PRIOR_INVOLVEMENT_STATUSES.has(row.prior_involvement_review_status)) {
      errors.push(at + ": некорректный статус проверки предыдущей вовлечённости.");
    } else if (row.prior_involvement_review_status === "Не допускается") {
      errors.push(at + ": предыдущая вовлечённость не позволяет считать оценивание независимым.");
    }
    if (row.independence_approved !== YES) {
      errors.push(at + ": независимость оценщика должна быть одобрена координатором.");
    }
    if (row.manifest_verified !== YES) {
      errors.push(at + ": оценщик не подтвердил проверку evidence manifest.");
    }
    if (!isUtcTimestamp(row.manifest_verified_at_utc)) {
      errors.push(at + ": manifest_verified_at_utc должен быть точным ISO UTC timestamp.");
    } else if (isUtcTimestamp(row.submitted_at_utc) &&
      Date.parse(row.manifest_verified_at_utc) > Date.parse(row.submitted_at_utc)) {
      errors.push(at + ": проверка evidence manifest должна предшествовать отправке формы.");
    }
    if (row.other_form_seen_before_submission !== NO) {
      errors.push(at + ": до сдачи своей формы оценщик не должен видеть форму другого оценщика.");
    }
    if (row.discussion_before_submission !== NO) {
      errors.push(at + ": обсуждение оценок до сдачи обеих форм запрещено.");
    }

    if (row.evidence_manifest_sha256 && !HASH_PATTERN.test(row.evidence_manifest_sha256)) {
      errors.push(at + ": evidence_manifest_sha256 должен быть 64-символьным SHA-256 в нижнем регистре.");
    }
    if (row.instructions_sha256 && !HASH_PATTERN.test(row.instructions_sha256)) {
      errors.push(at + ": instructions_sha256 должен быть 64-символьным SHA-256 в нижнем регистре.");
    }
    if (row.assessment_sha256 && !HASH_PATTERN.test(row.assessment_sha256)) {
      errors.push(at + ": assessment_sha256 должен быть 64-символьным SHA-256 в нижнем регистре.");
    }

    if (!isUtcTimestamp(row.submitted_at_utc)) {
      errors.push(at + ": submitted_at_utc должен быть точным ISO UTC timestamp.");
    }
    if (!isUtcTimestamp(row.coordinator_received_at_utc)) {
      errors.push(at + ": coordinator_received_at_utc должен быть точным ISO UTC timestamp.");
    } else if (isUtcTimestamp(row.submitted_at_utc) &&
      Date.parse(row.coordinator_received_at_utc) < Date.parse(row.submitted_at_utc)) {
      errors.push(at + ": coordinator_received_at_utc не может быть раньше submitted_at_utc.");
    }
  });

  if (pilotIds.size > 1) errors.push("Обе формы должны относиться к одному pilot_id.");
  if (roundIds.size > 1) errors.push("Обе формы должны относиться к одному round_id.");
  if (methodologyVersions.size > 1) errors.push("Обе формы должны использовать одну версию методики.");
  if (slots.size !== 2 || !slots.has("A") || !slots.has("B")) {
    errors.push("Реестр должен содержать ровно один слот A и один слот B.");
  }

  const compareFields = [
    ["evidence_manifest_sha256", "обоим оценщикам должен быть передан один evidence manifest"],
    ["instructions_sha256", "обоим оценщикам должна быть передана одна инструкция"]
  ];
  const validRows = rows.filter(row => row && typeof row === "object" && !Array.isArray(row));
  for (const [field, message] of compareFields) {
    const values = new Set(validRows.map(row => String(row[field] || "").trim()).filter(Boolean));
    if (values.size > 1) errors.push(message + ".");
  }

  return errors;
}

async function validateAssessmentRun(options) {
  const {
    root = process.cwd(),
    custodyRawContent,
    trustedCustodySha256,
    custodyPath,
    instructionsPath,
    evidenceManifestPath,
    trustedManifestSha256,
    evidenceRegisterPath
  } = options || {};

  if (!Buffer.isBuffer(custodyRawContent) && typeof custodyRawContent !== "string") {
    return { ok: false, errors: ["Не переданы исходные байты custody register."], assessors: [] };
  }

  const custodyBytes = Buffer.isBuffer(custodyRawContent)
    ? custodyRawContent
    : Buffer.from(custodyRawContent, "utf8");
  if (typeof trustedCustodySha256 !== "string" || !HASH_PATTERN.test(trustedCustodySha256)) {
    return {
      ok: false,
      errors: ["Нужно передать доверенный SHA-256 custody register (64 lowercase hex)."],
      assessors: []
    };
  }

  const custodyRegisterSha256 = crypto.createHash("sha256").update(custodyBytes).digest("hex");
  if (custodyRegisterSha256 !== trustedCustodySha256) {
    return {
      ok: false,
      errors: ["SHA-256 custody register не совпадает с доверенным значением; CSV не разбирался."],
      assessors: [],
      custodyRegisterSha256
    };
  }

  let custodyRows;
  try {
    custodyRows = parseCsv(custodyBytes.toString("utf8"));
  } catch (error) {
    return {
      ok: false,
      errors: ["Не удалось разобрать custody register: " + error.message],
      assessors: [],
      custodyRegisterSha256
    };
  }

  const errors = validateCustodyRows(custodyRows);
  if (errors.length) {
    return { ok: false, errors, assessors: [], custodyRegisterSha256 };
  }

  if (typeof trustedManifestSha256 !== "string" || !HASH_PATTERN.test(trustedManifestSha256)) {
    return {
      ok: false,
      errors: ["Нужно передать доверенный SHA-256 evidence manifest (64 lowercase hex)."],
      assessors: [],
      custodyRegisterSha256
    };
  }

  let protectedFiles;
  try {
    protectedFiles = new Set(
      [custodyPath, instructionsPath, evidenceManifestPath, evidenceRegisterPath]
        .filter(value => typeof value === "string" && value.trim())
        .map(value => path.resolve(root, ...normalizeRelativePath(value)).normalize("NFC").toLowerCase())
    );
    for (const row of custodyRows) {
      const assessmentPath = path.resolve(root, ...normalizeRelativePath(row.assessment_file)).normalize("NFC").toLowerCase();
      if (protectedFiles.has(assessmentPath)) {
        errors.push("Файл формы не может совпадать с custody register, инструкцией или evidence manifest.");
      }
    }
  } catch (error) {
    errors.push("Не удалось безопасно разрешить путь файла формы или custody: " + error.message);
  }
  if (errors.length) {
    return { ok: false, errors, assessors: [], custodyRegisterSha256 };
  }

  let manifestResult;
  try {
    manifestResult = await verifyManifest(root, evidenceManifestPath, trustedManifestSha256);
    if (!manifestResult.ok) {
      errors.push("Проверка evidence pack не пройдена.");
      errors.push(...manifestResult.errors);
      for (const item of manifestResult.results || []) {
        if (!item.ok) {
          errors.push(item.path + (item.error ? ": " + item.error : ": размер или SHA-256 не совпадает."));
        }
      }
    }
  } catch (error) {
    errors.push("Не удалось проверить evidence manifest: " + error.message);
  }

  let normalizedEvidenceRegisterPath = null;
  try {
    if (typeof evidenceRegisterPath !== "string" || !evidenceRegisterPath.trim()) {
      throw new Error("Путь к evidence register обязателен.");
    }
    safeResolve(root, evidenceRegisterPath);
    normalizedEvidenceRegisterPath = normalizeRelativePath(evidenceRegisterPath)
      .join("/").normalize("NFC").toLowerCase();
    const manifestListsRegister = (manifestResult?.results || []).some(item => {
      try {
        return normalizeRelativePath(item.path).join("/").normalize("NFC").toLowerCase() ===
          normalizedEvidenceRegisterPath;
      } catch {
        return false;
      }
    });
    if (!manifestListsRegister) {
      errors.push("Evidence register не включён в доверенный frozen evidence manifest.");
    }
  } catch (error) {
    errors.push("Не удалось проверить путь evidence register: " + error.message);
  }

  let instructionsHash = null;
  try {
    const instructionsFile = safeResolve(root, instructionsPath);
    instructionsHash = (await hashFile(instructionsFile)).sha256;
  } catch (error) {
    errors.push("Не удалось проверить файл инструкции: " + error.message);
  }

  const assessors = [];
  const seenPhysicalFiles = new Map();
  for (const row of custodyRows) {
    const at = "Оценщик " + row.reviewer_slot;
    if (manifestResult && manifestResult.manifestSha256 &&
      row.evidence_manifest_sha256 !== manifestResult.manifestSha256) {
      errors.push(at + ": hash в реестре не совпадает с доверенным hash manifest.");
    }
    if (instructionsHash && row.instructions_sha256 !== instructionsHash) {
      errors.push(at + ": hash инструкции не совпадает с фактическим файлом.");
    }

    try {
      const assessmentFile = safeResolve(root, row.assessment_file);
      const actual = await hashFile(assessmentFile);
      if (actual.fileIdentity && actual.fileIdentity.inode !== "0") {
        const identity = actual.fileIdentity.device + ":" + actual.fileIdentity.inode;
        if (seenPhysicalFiles.has(identity)) {
          errors.push(at + ": форма использует тот же физический файл через hard link, что и слот " +
            seenPhysicalFiles.get(identity) + ".");
        } else {
          seenPhysicalFiles.set(identity, row.reviewer_slot);
        }
      }
      const hashMatches = actual.sha256 === row.assessment_sha256;
      if (!hashMatches) errors.push(at + ": SHA-256 формы не совпадает с зафиксированным.");
      assessors.push({
        slot: row.reviewer_slot,
        assessorId: row.assessor_id,
        assessmentFile: row.assessment_file,
        ok: hashMatches,
        sha256: actual.sha256
      });
    } catch (error) {
      errors.push(at + ": не удалось безопасно проверить форму: " + error.message);
      assessors.push({
        slot: row.reviewer_slot,
        assessorId: row.assessor_id,
        assessmentFile: row.assessment_file,
        ok: false
      });
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    assessors,
    custodyRegisterSha256,
    evidenceManifestSha256: manifestResult ? manifestResult.manifestSha256 : null,
    instructionsSha256: instructionsHash,
    evidenceRegisterPath: normalizedEvidenceRegisterPath
  };
}

async function main(argv = process.argv.slice(2)) {
  if (argv.length !== 6) {
    console.error("Использование: node tools/validate-independent-assessment-run.js <custody.csv> <instructions.md> <evidence-manifest.json> <trusted-manifest-sha256> <trusted-custody-sha256> <evidence-register.csv>");
    return 2;
  }

  const [custodyPath, instructionsPath, evidenceManifestPath, trustedManifestSha256, trustedCustodySha256, evidenceRegisterPath] = argv;
  const root = process.cwd();
  try {
    const custodyFile = safeResolve(root, custodyPath);
    const custodyRawContent = await readStableFile(custodyFile);
    const result = await validateAssessmentRun({
      root,
      custodyRawContent,
      trustedCustodySha256,
      custodyPath,
      instructionsPath,
      evidenceManifestPath,
      trustedManifestSha256,
      evidenceRegisterPath
    });

    for (const assessor of result.assessors) {
      console.log((assessor.ok ? "OK  " : "FAIL") + " оценщик " + assessor.slot +
        " / " + assessor.assessorId + " / " + assessor.assessmentFile);
    }
    if (result.custodyRegisterSha256) {
      console.log("Custody register SHA-256: " + result.custodyRegisterSha256);
    }
    if (result.evidenceManifestSha256) {
      console.log("Evidence manifest SHA-256: " + result.evidenceManifestSha256);
    }
    if (result.instructionsSha256) {
      console.log("Instructions SHA-256: " + result.instructionsSha256);
    }
    if (result.evidenceRegisterPath) {
      console.log("Verified evidence register: " + result.evidenceRegisterPath);
    }
    for (const error of result.errors) console.error(error);
    if (!result.ok) {
      console.error("Контроль независимого оценивания не пройден.");
      return 1;
    }
    console.log("Контроль пройден: доверенный hash custody register, evidence pack и инструкции подтверждены; отдельные формы A/B совпадают с зафиксированными SHA-256.");
    console.log("Примечание: инструмент не доказывает личность, компетенцию или фактическое отсутствие неформальных контактов между людьми.");
    return 0;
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
  REQUIRED_COLUMNS,
  validateCustodyRows,
  validateAssessmentRun,
  main
};
