#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { parseCsv, validateAssessment, validateEvidenceRegister, validateSourceReferences,
  compareAssessments, renderMarkdown } = require("./compare-pilot-assessments.js");
const { comparePrioritizationAssessments, renderMarkdown: renderPrioritizationMarkdown } =
  require("./compare-pilot-prioritization.js");
const { validateAssessmentRun } = require("./validate-independent-assessment-run.js");
const { safeResolve, normalizeRelativePath, readStableFile, hashFile, verifyManifest } =
  require("./pilot-evidence-manifest.js");

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function pathKey(value) {
  return normalizeRelativePath(value).join("/").normalize("NFC").toLowerCase();
}

function findManifestFile(manifestResult, relativePath) {
  const expected = pathKey(relativePath);
  return (manifestResult.results || []).find(item => {
    try {
      return pathKey(item.path) === expected;
    } catch {
      return false;
    }
  }) || null;
}

function safeMarkdownText(value) {
  const flattened = String(value === null || value === undefined ? "" : value)
    .split(String.fromCharCode(13)).join(" ")
    .split(String.fromCharCode(10)).join(" ");
  const entities = flattened.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const special = "\\*_{}[]()!#|" + String.fromCharCode(96);
  return Array.from(entities, char => special.includes(char) ? "\\" + char : char).join("");
}

function comparisonPreamble({
  mode,
  manifestHash,
  custodyHash,
  registerPath,
  registerHash,
  instructionsHash,
  formAHash,
  formBHash
}) {
  return [
    "# BI&GO — проверенное сравнение независимых оценок",
    "",
    "- Режим сравнения: " + mode,
    "- SHA-256 evidence manifest: " + manifestHash,
    "- SHA-256 custody register: " + custodyHash,
    "- Проверенный evidence register: " + safeMarkdownText(registerPath),
    "- SHA-256 evidence register: " + registerHash,
    "- SHA-256 инструкции: " + instructionsHash,
    "- SHA-256 формы A: " + formAHash,
    "- SHA-256 формы B: " + formBHash,
    "",
    "Проверка custody, общего evidence pack, инструкции, обеих форм и evidence register завершена до расчёта сравнительных показателей.",
    "",
    "---",
    ""
  ].join("\n");
}

async function runFrozenComparison(options) {
  const {
    mode,
    root = process.cwd(),
    custodyPath,
    instructionsPath,
    evidenceManifestPath,
    trustedManifestSha256,
    trustedCustodySha256,
    evidenceRegisterPath
  } = options || {};

  if (!["diagnostic", "prioritization"].includes(mode)) {
    throw new Error("mode должен быть diagnostic или prioritization.");
  }

  const custodyFile = safeResolve(root, custodyPath);
  const custodyBytes = await readStableFile(custodyFile);
  const custodyResult = await validateAssessmentRun({
    root,
    custodyRawContent: custodyBytes,
    trustedCustodySha256,
    custodyPath,
    instructionsPath,
    evidenceManifestPath,
    trustedManifestSha256,
    evidenceRegisterPath
  });

  if (!custodyResult.ok) {
    throw new Error("Проверка custody не пройдена:\n- " + custodyResult.errors.join("\n- "));
  }

  // The validated bytes are reused; the custody file is not re-opened or re-parsed
  // from a path after its external trust anchor has been checked.
  const custodyRows = parseCsv(custodyBytes.toString("utf8"));
  const rowBySlot = new Map(custodyRows.map(row => [row.reviewer_slot, row]));
  const rowA = rowBySlot.get("A");
  const rowB = rowBySlot.get("B");
  if (!rowA || !rowB) throw new Error("В проверенном custody register отсутствует слот A или B.");

  const instructionsBytes = await readStableFile(safeResolve(root, instructionsPath));
  const instructionsHash = sha256(instructionsBytes);
  if (instructionsHash !== custodyResult.instructionsSha256) {
    throw new Error("Файл инструкции изменился после проверки custody register.");
  }

  // Read the exact evidence register bytes that will be handed to the comparison
  // functions, then compare those bytes with a fresh verification of the trusted
  // manifest. This prevents a path substitution between validation and comparison.
  const evidenceBytes = await readStableFile(safeResolve(root, evidenceRegisterPath));
  const evidenceHash = sha256(evidenceBytes);
  const manifestResult = await verifyManifest(root, evidenceManifestPath, trustedManifestSha256);
  if (!manifestResult.ok) {
    const details = (manifestResult.errors || []).concat(
      (manifestResult.results || []).filter(item => !item.ok)
        .map(item => item.path + (item.error ? ": " + item.error : ": SHA-256 или размер не совпадает."))
    );
    throw new Error("Повторная проверка frozen evidence pack не пройдена:\n- " + details.join("\n- "));
  }
  const registerEntry = findManifestFile(manifestResult, evidenceRegisterPath);
  if (!registerEntry || !registerEntry.ok || registerEntry.actualSha256 !== evidenceHash) {
    throw new Error("Байты evidence register, передаваемые компаратору, не совпадают с файлом из trusted evidence manifest.");
  }

  const evidenceRows = parseCsv(evidenceBytes.toString("utf8"));
  const forms = {};
  const formHashes = {};
  const seenPhysicalFiles = new Map();

  for (const [slot, custodyRow] of [["A", rowA], ["B", rowB]]) {
    const formPath = safeResolve(root, custodyRow.assessment_file);
    const formBytes = await readStableFile(formPath);
    const formHash = sha256(formBytes);
    if (formHash !== custodyRow.assessment_sha256) {
      throw new Error("Форма " + slot + " изменилась после проверки custody; сравнение остановлено.");
    }
    const pathHash = await hashFile(formPath);
    if (pathHash.sha256 !== formHash) {
      throw new Error("Файл формы " + slot + " изменился во время повторной проверки.");
    }
    if (pathHash.fileIdentity && pathHash.fileIdentity.inode !== "0") {
      const identity = pathHash.fileIdentity.device + ":" + pathHash.fileIdentity.inode;
      if (seenPhysicalFiles.has(identity)) {
        throw new Error("Формы A/B после custody-проверки указывают на один физический файл (hard link).");
      }
      seenPhysicalFiles.set(identity, slot);
    }
    forms[slot] = parseCsv(formBytes.toString("utf8"));
    formHashes[slot] = formHash;
  }

  let report;
  let markdown;
  if (mode === "diagnostic") {
    const evidenceErrors = [
      ...validateEvidenceRegister(evidenceRows, "Evidence register"),
      ...validateSourceReferences(forms.A, evidenceRows, "Assessor A"),
      ...validateSourceReferences(forms.B, evidenceRows, "Assessor B"),
      ...validateAssessment(forms.A, "Assessor A"),
      ...validateAssessment(forms.B, "Assessor B")
    ];
    if (evidenceErrors.length) {
      throw new Error("Содержательная проверка диагностических форм не пройдена:\n- " + evidenceErrors.join("\n- "));
    }
    report = compareAssessments(forms.A, forms.B);
    markdown = renderMarkdown(report);
  } else {
    for (const [slot, rows] of [["A", forms.A], ["B", forms.B]]) {
      const mismatches = rows.filter(row => String(row.evidence_pack_sha256 || "") !== trustedManifestSha256);
      if (mismatches.length) {
        throw new Error("Форма " + slot + " содержит evidence_pack_sha256, отличный от доверенного SHA-256 manifest.");
      }
    }
    report = comparePrioritizationAssessments(forms.A, forms.B, evidenceRows);
    markdown = renderPrioritizationMarkdown(report);
  }

  return {
    ok: true,
    mode,
    custodyRegisterSha256: custodyResult.custodyRegisterSha256,
    evidenceManifestSha256: manifestResult.manifestSha256,
    evidenceRegisterPath: registerEntry.path,
    evidenceRegisterSha256: evidenceHash,
    instructionsSha256: instructionsHash,
    assessorAFileSha256: formHashes.A,
    assessorBFileSha256: formHashes.B,
    report,
    markdown: comparisonPreamble({
      mode,
      manifestHash: manifestResult.manifestSha256,
      custodyHash: custodyResult.custodyRegisterSha256,
      registerPath: registerEntry.path,
      registerHash: evidenceHash,
      instructionsHash,
      formAHash: formHashes.A,
      formBHash: formHashes.B
    }) + markdown
  };
}

async function main(argv = process.argv.slice(2)) {
  if (argv.length < 7 || argv.length > 8) {
    console.error(
      "Использование: node tools/run-frozen-assessment-comparison.js " +
      "<diagnostic|prioritization> <custody.csv> <instructions.md> <evidence-manifest.json> " +
      "<trusted-manifest-sha256> <trusted-custody-sha256> <evidence-register.csv> [report.md]"
    );
    return 2;
  }

  const [mode, custodyPath, instructionsPath, evidenceManifestPath,
    trustedManifestSha256, trustedCustodySha256, evidenceRegisterPath, outputPath] = argv;

  try {
    const result = await runFrozenComparison({
      mode,
      root: process.cwd(),
      custodyPath,
      instructionsPath,
      evidenceManifestPath,
      trustedManifestSha256,
      trustedCustodySha256,
      evidenceRegisterPath
    });

    if (outputPath) {
      const outputFile = safeResolve(process.cwd(), outputPath, { mustExist: false });
      fs.writeFileSync(outputFile, result.markdown, {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600
      });
      console.log("Проверенный отчёт создан: " + path.relative(process.cwd(), outputFile));
    } else {
      process.stdout.write(result.markdown);
    }

    console.log("Custody SHA-256: " + result.custodyRegisterSha256);
    console.log("Evidence manifest SHA-256: " + result.evidenceManifestSha256);
    console.log("Evidence register SHA-256: " + result.evidenceRegisterSha256);
    console.log("Проверенный путь реестра: " + result.evidenceRegisterPath);
    console.log("Сравнение выполнено только после проверки обоих frozen evidence и custody.");
    return 0;
  } catch (error) {
    console.error(error.message);
    console.error("Сравнение не выполнено; отчёт не создан.");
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
  sha256,
  pathKey,
  findManifestFile,
  comparisonPreamble,
  safeMarkdownText,
  runFrozenComparison,
  main
};
