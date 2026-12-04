#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const TEMPLATE_FILES = Object.freeze([
  Object.freeze(["pilots/REAL-PILOT-GATES.md", "admin/REAL-PILOT-GATES.md"]),
  Object.freeze(["docs/25-independent-assessment-custody.md", "admin/INDEPENDENT-ASSESSMENT-CUSTODY.md"]),
  Object.freeze(["pilots/templates/real-pilot-intake.md", "admin/real-pilot-intake.md"]),
  Object.freeze(["pilots/templates/consent-and-data-handling-record.md", "admin/consent-and-data-handling-record.md"]),
  Object.freeze(["pilots/templates/independent-assessment-custody-template.csv", "admin/assessment-custody.csv"]),
  Object.freeze(["pilots/templates/independent-assessor-instructions.md", "admin/assessor-instructions.md"]),
  Object.freeze(["pilots/templates/owner-decision-log-template.csv", "admin/owner-decision-log.csv"]),
  Object.freeze(["pilots/templates/evidence-register-template.csv", "pack/evidence-register.csv"]),
  Object.freeze(["pilots/templates/diagnostic-assessment-template.csv", "submissions/assessor-a/diagnostic-assessment.csv"]),
  Object.freeze(["pilots/templates/diagnostic-assessment-template.csv", "submissions/assessor-b/diagnostic-assessment.csv"]),
  Object.freeze(["pilots/templates/independent-opportunity-prioritization-template.csv", "submissions/assessor-a/opportunity-prioritization.csv"]),
  Object.freeze(["pilots/templates/independent-opportunity-prioritization-template.csv", "submissions/assessor-b/opportunity-prioritization.csv"])
]);

const DIRECTORY_PATHS = Object.freeze([
  "admin",
  "pack",
  "submissions",
  "submissions/assessor-a",
  "submissions/assessor-b",
  "reports"
]);

const WORKSPACE_README = `# Приватная рабочая папка BI&GO

Эта папка создана инструментом \`init-private-pilot-workspace.js\`. В ней нет реальных данных компании: только пустые формы и рабочие инструкции.

## Обязательные правила

1. Храните папку вне клона публичного репозитория BI&GO. Генератор проверяет это при создании. Родительский каталог должен уже существовать; генератор создаёт только конечную папку.
2. Все файлы внутри игнорируются Git через локальный \`.gitignore\`, кроме этого README и самого \`.gitignore\`. Не используйте \`git add -f\` для данных, форм, манифестов или отчётов.
3. Структура каталогов — организационное удобство, а не полноценная система разграничения доступа. Не предоставляйте оценщикам общий доступ к обеим папкам \`submissions/assessor-a\` и \`submissions/assessor-b\`. Передавайте каждому оценщику только его собственную форму через согласованный защищённый канал или отдельное защищённое пространство.
4. Перед копированием источников завершите согласование scope, цели, периода, категорий данных, разрешений на обработку, доступа, срока хранения и удаления. Смотрите \`admin/real-pilot-intake.md\`, \`admin/consent-and-data-handling-record.md\` и \`admin/REAL-PILOT-GATES.md\`.
5. По возможности используйте агрегированные или обезличенные выдержки, а не исходные документы. Не помещайте идентификаторы, ключи деанонимизации, персональные или иные чувствительные данные в публичный GitHub.
6. На POSIX системах каталоги создаются с правами \`0700\`, файлы — \`0600\`. На Windows генератор автоматически применяет защищённый NTFS DACL: FullControl только для текущего пользователя, SYSTEM и локальной группы Administrators. Запускайте создание от имени той Windows-учётной записи, которая будет координатором и владельцем workspace.
7. Windows-ACL не разделяют A/B внутри одной учётной записи: оба набора файлов доступны текущему пользователю. Для независимых оценщиков используйте отдельные защищённые учётные записи/хранилища и передавайте каждому только его форму. Администраторы и SYSTEM сохраняют доступ.
8. \`.gitignore\` — дополнительная защита от случайного добавления, а не шифрование и не контроль доступа. ACL также не шифруют содержимое, не защищают от компрометации текущей учётной записи, вредоносного ПО под ней или локального администратора. Храните workspace на зашифрованном диске/в одобренном хранилище.

## Проверка и повторное применение NTFS ACL в Windows

Генератор применяет ограниченный ACL автоматически при создании workspace. Перед добавлением данных и после переноса папки выполните аудит из PowerShell. Укажите путь к клону BI&GO в BIGO_REPO:

\`\`\`powershell
$env:BIGO_REPO = "C:\\path\\to\\Business-Intelligence-Growth-Diagnostic"
$aclTool = Join-Path $env:BIGO_REPO "tools\\harden-private-pilot-workspace.ps1"

# Только аудит; ничего не изменяет
powershell.exe -NoProfile -ExecutionPolicy Bypass -File $aclTool -WorkspacePath (Get-Location).Path
if ($LASTEXITCODE -ne 0) { throw "Проверка NTFS ACL не пройдена." }

# Повторно применить ограниченный ACL (изменяет разрешения)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File $aclTool -WorkspacePath (Get-Location).Path -Apply
if ($LASTEXITCODE -ne 0) { throw "Не удалось применить NTFS ACL." }

# Повторный аудит после применения
powershell.exe -NoProfile -ExecutionPolicy Bypass -File $aclTool -WorkspacePath (Get-Location).Path
if ($LASTEXITCODE -ne 0) { throw "Повторная проверка NTFS ACL не пройдена." }
\`\`\`

Инструмент принимает только существующий workspace на локальном томе NTFS, отказывается менять клон публичного репозитория и прекращает работу при обнаружении symlink/junction/reparse point в пути или внутри workspace, а также hard link на файл с несколькими NTFS-ссылками. При ошибке во время применения часть ACL может быть уже изменена: закройте workspace, устраните причину и повторите -Apply. Не запускайте обработку клиентских данных до успешного аудита.

## Структура

- \`admin/\` — согласование, custody register, инструкции и журнал решения собственника.
- \`pack/\` — только одобренные материалы и заполненный \`evidence-register.csv\`; сюда не копируются лишние исходники.
- \`submissions/assessor-a/\` и \`submissions/assessor-b/\` — раздельные формы. До сдачи не объединять и не показывать оценщикам чужую форму.
- \`reports/\` — локальные итоговые отчёты.

## Создание и проверка evidence pack

Перейдите в эту папку. В переменной \`BIGO_REPO\` укажите абсолютный путь к локальному клону репозитория:

\`\`\`bash
BIGO_REPO="/absolute/path/to/Business-Intelligence-Growth-Diagnostic"
node "$BIGO_REPO/tools/pilot-evidence-manifest.js" create \
  pack/evidence-manifest.json \
  pack/evidence-register.csv pack/E01.csv pack/E02.csv
\`\`\`

Замените \`E01.csv\` и \`E02.csv\` фактически существующими одобренными файлами. Включайте \`evidence-register.csv\` в manifest обязательно.

Получите SHA-256 manifest и зафиксируйте его отдельно в доверенном журнале/канале:
- Linux/macOS: \`sha256sum pack/evidence-manifest.json\`
- PowerShell: \`(Get-FileHash pack/evidence-manifest.json -Algorithm SHA256).Hash.ToLower()\`


Создание manifest в Windows PowerShell:
\`\`\`powershell
$env:BIGO_REPO = "C:\\path\\to\\Business-Intelligence-Growth-Diagnostic"
node "$env:BIGO_REPO\\tools\\pilot-evidence-manifest.js" create pack\\evidence-manifest.json pack\\evidence-register.csv pack\\E01.csv pack\\E02.csv
(Get-FileHash pack\\evidence-manifest.json -Algorithm SHA256).Hash.ToLower()
\`\`\`
Оба оценщика должны получить один и тот же frozen pack и файл \`admin/assessor-instructions.md\`, подтвердить manifest hash и записать UTC-время проверки до отправки формы.

## Сравнение после сдачи A и B

После заполнения \`admin/assessment-custody.csv\` координатор фиксирует SHA-256 точных байтов CSV отдельно от него. После этого выполните из корня workspace:

Диагностика девяти областей:
\`\`\`bash
node "$BIGO_REPO/tools/run-frozen-assessment-comparison.js" diagnostic \
  admin/assessment-custody.csv admin/assessor-instructions.md \
  pack/evidence-manifest.json "$TRUSTED_MANIFEST_SHA256" \
  "$TRUSTED_CUSTODY_SHA256" pack/evidence-register.csv \
  reports/diagnostic-comparison.md
\`\`\`

Приоритизация возможностей:
\`\`\`bash
node "$BIGO_REPO/tools/run-frozen-assessment-comparison.js" prioritization \
  admin/assessment-custody.csv admin/assessor-instructions.md \
  pack/evidence-manifest.json "$TRUSTED_MANIFEST_SHA256" \
  "$TRUSTED_CUSTODY_SHA256" pack/evidence-register.csv \
  reports/prioritization-comparison.md
\`\`\`

Windows PowerShell (из корня workspace):
\`\`\`powershell
$env:BIGO_REPO = "C:\\path\\to\\Business-Intelligence-Growth-Diagnostic"
$env:TRUSTED_MANIFEST_SHA256 = "64_HEX_ОТ_КООРДИНАТОРА"
$env:TRUSTED_CUSTODY_SHA256 = "64_HEX_ИЗ_ЗАЩИЩЁННОГО_ЖУРНАЛА"
node "$env:BIGO_REPO\\tools\\run-frozen-assessment-comparison.js" diagnostic admin\\assessment-custody.csv admin\\assessor-instructions.md pack\\evidence-manifest.json "$env:TRUSTED_MANIFEST_SHA256" "$env:TRUSTED_CUSTODY_SHA256" pack\\evidence-register.csv reports\\diagnostic-comparison.md
\`\`\`

Для сравнения приоритизации возможностей в Windows PowerShell:
\`\`\`powershell
node "$env:BIGO_REPO\\tools\\run-frozen-assessment-comparison.js" prioritization admin\\assessment-custody.csv admin\\assessor-instructions.md pack\\evidence-manifest.json "$env:TRUSTED_MANIFEST_SHA256" "$env:TRUSTED_CUSTODY_SHA256" pack\\evidence-register.csv reports\\prioritization-comparison.md
\`\`\`

Оба доверенных hash должны быть получены до запуска из отдельно защищённого источника. Оркестратор не создаёт отчёт при ошибке проверки и не перезаписывает существующий файл. Реальные файлы не отправляются в GitHub.

## Границы гарантии

Инструменты проверяют целостность файлов, соответствие frozen manifest и технические условия custody. Они не доказывают личность или компетенцию оценщиков, правдивость деклараций, фактическое отсутствие неформального контакта или достоверность источников. Это также не юридическое согласие, DPA, DPIA или заключение о соответствии требованиям закона.
`;

const PRIVATE_GITIGNORE = `# Private pilot material is ignored by default.
/*
!/README.md
!/.gitignore
`;

const PACK_README = `# Evidence pack

Помещайте сюда только одобренные и минимизированные файлы доказательств. Реестр \`evidence-register.csv\` должен быть включён в frozen manifest. Не храните здесь ключи деанонимизации, пароли или исходные документы, если достаточно агрегированных выдержек.
`;

const SUBMISSION_README = `# Отправка оценщика

В этот каталог помещается только форма назначенного оценщика. Не давайте участникам общий доступ к двум submission-папкам. Файл после отправки не редактировать; для исправлений сохранять новую версию и повторно фиксировать custody.
`;

const REPORTS_README = `# Отчёты

Сюда локально записываются отчёты из \`run-frozen-assessment-comparison.js\`. Скрипт не перезаписывает уже существующие файлы.
`;

function isInside(candidate, base) {
  const relative = path.relative(base, candidate);
  return relative === "" ||
    (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep));
}

function resolveNewWorkspace(destination, repoRoot) {
  if (typeof destination !== "string" || !destination.trim() || !path.isAbsolute(destination)) {
    throw new Error("Укажите абсолютный путь к новой приватной папке; родительский каталог должен существовать.");
  }

  const realRepoRoot = fs.realpathSync(repoRoot);
  const resolved = path.resolve(destination);
  const parent = path.dirname(resolved);
  let realParent;
  try {
    realParent = fs.realpathSync(parent);
  } catch (error) {
    throw new Error("Родительский каталог workspace должен существовать: " + error.message);
  }

  const target = path.join(realParent, path.basename(resolved));
  if (isInside(target, realRepoRoot)) {
    throw new Error("Запрещено создавать приватный workspace внутри клона публичного BI&GO репозитория.");
  }

  try {
    fs.lstatSync(target);
    throw new Error("Целевой workspace уже существует; инструмент не перезаписывает и не очищает существующие каталоги.");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  return target;
}

function readTemplates(repoRoot) {
  return TEMPLATE_FILES.map(([source, target]) => {
    const absolute = path.resolve(repoRoot, source);
    const stat = fs.lstatSync(absolute);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error("Файл шаблона не является обычным файлом: " + source);
    }
    return { source, target, bytes: fs.readFileSync(absolute) };
  });
}

function hardenWindowsWorkspace(workspaceRoot, repoRoot) {
  const aclScript = path.join(repoRoot, "tools", "harden-private-pilot-workspace.ps1");
  if (!fs.existsSync(aclScript)) {
    throw new Error("Не найден скрипт ограничения NTFS ACL: " + aclScript);
  }

  const result = spawnSync("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    aclScript,
    "-WorkspacePath",
    workspaceRoot,
    "-Apply"
  ], {
    encoding: "utf8",
    windowsHide: true,
    env: {
      ...process.env,
      PSModulePath: [
        path.join(
          process.env.SystemRoot || "C:\\Windows",
          "System32",
          "WindowsPowerShell",
          "v1.0",
          "Modules"
        ),
        process.env.PSModulePath
      ].filter(Boolean).join(path.delimiter)
    }
  });

  if (result.error) {
    throw new Error("Не удалось запустить Windows ACL hardening: " + result.error.message);
  }
  if (result.status !== 0) {
    const details = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
    throw new Error("Не удалось применить защищённый NTFS ACL." + (details ? "\n" + details : ""));
  }
}

function writePrivateFile(filePath, bytes) {
  const descriptor = fs.openSync(filePath, "wx", 0o600);
  try {
    fs.writeFileSync(descriptor, bytes);
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
}

function createWorkspace(destination, options = {}) {
  const repoRoot = options.repoRoot || path.resolve(__dirname, "..");
  const realRepoRoot = fs.realpathSync(repoRoot);
  const templates = readTemplates(realRepoRoot);
  const workspaceRoot = resolveNewWorkspace(destination, realRepoRoot);
  const createdFiles = [];
  let workspaceCreated = false;

  try {
    fs.mkdirSync(workspaceRoot, { mode: 0o700 });
    workspaceCreated = true;
    for (const relative of DIRECTORY_PATHS) {
      fs.mkdirSync(path.join(workspaceRoot, relative), { mode: 0o700 });
    }

    const generated = [
      ["README.md", WORKSPACE_README],
      [".gitignore", PRIVATE_GITIGNORE],
      ["pack/README.md", PACK_README],
      ["submissions/assessor-a/README.md", SUBMISSION_README],
      ["submissions/assessor-b/README.md", SUBMISSION_README],
      ["reports/README.md", REPORTS_README]
    ];

    for (const [relative, bytes] of generated) {
      writePrivateFile(path.join(workspaceRoot, relative), Buffer.from(bytes, "utf8"));
      createdFiles.push(relative);
    }
    for (const template of templates) {
      writePrivateFile(path.join(workspaceRoot, template.target), template.bytes);
      createdFiles.push(template.target);
    }

    if (process.platform === "win32") {
      hardenWindowsWorkspace(workspaceRoot, realRepoRoot);
    }

    return {
      workspacePath: workspaceRoot,
      directories: DIRECTORY_PATHS.slice(),
      files: createdFiles
    };
  } catch (error) {
    // Never remove a path that this process did not successfully create.
    // Another process may win the mkdir race after the preflight check.
    if (workspaceCreated) {
      fs.rmSync(workspaceRoot, { recursive: true, force: true });
    }
    throw error;
  }
}

function main(argv = process.argv.slice(2)) {
  if (argv.length !== 1) {
    console.error("Использование: node tools/init-private-pilot-workspace.js <absolute-new-directory-with-existing-parent-outside-repository>");
    return 2;
  }

  try {
    const result = createWorkspace(argv[0]);
    console.log("Приватная рабочая папка создана: " + result.workspacePath);
    console.log("Создано файлов: " + result.files.length);
    console.log(process.platform === "win32"
      ? "NTFS ACL применены и проверены: текущий пользователь, SYSTEM, Administrators."
      : "Права POSIX: каталоги 0700, файлы 0600.");
    console.log("Git ignore включён по умолчанию. Проверьте README.md перед передачей материалов.");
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
  TEMPLATE_FILES,
  DIRECTORY_PATHS,
  isInside,
  resolveNewWorkspace,
  readTemplates,
  createWorkspace,
  hardenWindowsWorkspace,
  main
};
