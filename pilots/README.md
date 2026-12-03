# Пилоты BI&GO

**Цель каталога:** обеспечить повторяемый, конфиденциальный и проверяемый процесс применения методологии.

## Правила

1. В публичном репозитории допускаются только синтетические примеры и шаблоны.
2. Реальные данные компании не добавляются в GitHub, даже после частичного обезличивания, без отдельного разрешения владельца и проверки риска повторной идентификации.
3. Реальный пилот проводится по протоколу [калибровки](../docs/23-diagnostic-calibration-pilot-protocol.md).
4. До выдачи форм оценщикам координатор фиксирует пакет доказательств и его контрольную сумму/версию.
5. Два диагноста получают одинаковый пакет и заполняют формы независимо. До фиксации обеих форм обсуждение оценок запрещено.
6. Исходные формы не перезаписываются после согласования. Итог фасилитации хранится отдельно.
7. Не усреднять оценки девяти разных областей и не превращать score в автоматическое решение.
8. Для малой выборки использовать описательное сравнение. Kappa/alpha/ICC не рассчитывать без подходящего дизайна, достаточных наблюдений и заранее выбранной модели.

## Синтетический стенд

В [synthetic-case-p001](synthetic-case-p001/CASE-BRIEF.md) создан вымышленный сервисный бизнес, для которого собраны согласованные учебные источники. Внутри есть две демонстрационные оценочные формы, сформированные разными аналитическими проходами, и пример отчёта сравнения.

**Важно:** A/B в синтетическом стенде — не два независимых человека и не реальный пилот. Это проверка полноты форм, компаратора и фасилитационного процесса. Она не подтверждает межэкспертную воспроизводимость BI&GO.

## Синтетическая приоритизация P-001

В [prioritization](synthetic-case-p001/prioritization/) есть шесть сценарных возможностей, отдельный журнал имитационных решений собственника и автоматический отчёт. В журнале есть структурированный `owner_priority`, не зависящий от текста решения. Используйте:
- [якоря приоритизации](../docs/24-prioritization-calibration-and-pilot.md);
- [кандидатов возможностей](synthetic-case-p001/prioritization/opportunities.csv);
- [имитационный журнал решений](synthetic-case-p001/prioritization/owner-decisions.csv);
- [шаблон оценки возможностей](templates/opportunity-prioritization-template.csv);
- [шаблон журнала решений](templates/owner-decision-log-template.csv);
- [результат dry-run](synthetic-case-p001/prioritization/dry-run-report.md).

Команда:
```bash
node tools/report-pilot-prioritization.js \
  pilots/synthetic-case-p001/prioritization/opportunities.csv \
  pilots/synthetic-case-p001/evidence-register.csv \
  pilots/synthetic-case-p001/prioritization/owner-decisions.csv \
  /tmp/p001-prioritization.md \
  --synthetic
```

Для реального кейса используйте те же CSV-поля, но **не** передавайте `--synthetic`: отчёт будет нейтральным и не получит оговорок о вымышленной компании P-001.

**Ограничение:** журнал решений синтетический и не отражает волю реального собственника. Не пересматривать веса по одному кейсу.

## Двойная оценка приоритизации возможностей

Два оценщика работают с одинаковым frozen evidence pack и теми же определениями возможностей, но заполняют отдельные формы:
- [шаблон оценки возможностей](templates/opportunity-prioritization-template.csv) — скопировать в `assessor-a-opportunities.csv` и `assessor-b-opportunities.csv`;
- каждый независимо ставит пять баллов 1–5 и заполняет все пять rationale, grade A/B/C/D, source IDs, risk gate и ограничения;
- не обсуждать оценки до фиксации обеих форм;
- сохранять одинаковый полный набор `opportunity_id`; при изменении определения версии форм и evidence pack нужно согласовать заново.

Команда сравнения:
```bash
node tools/compare-pilot-prioritization.js \
  assessor-a-opportunities.csv \
  assessor-b-opportunities.csv \
  evidence-register.csv \
  prioritization-agreement.md
```

Отчёт показывает точное совпадение мест, среднюю абсолютную разницу итоговых score и рангов, разницу по пяти критериям, risk gate, источникам и границам возможности. Это не статистическая валидация весов и не заменяет фасилитацию. Не рассчитывать kappa/alpha/ICC на малой серии.

## Независимое оценивание и custody register

Перед сравнением двух форм используйте:
- [шаблон custody register](templates/independent-assessment-custody-template.csv);
- [инструкцию оценщику](templates/independent-assessor-instructions.md);
- [валидатор независимого оценивания](../tools/validate-independent-assessment-run.js).

Команда из приватной рабочей папки:
```bash
node tools/validate-independent-assessment-run.js \
  assessment-custody.csv \
  assessor-instructions.md \
  pack/evidence-manifest.json \
  "$TRUSTED_MANIFEST_SHA256"
```

Только после статуса pass запускайте compare-pilot-assessments.js. Валидатор проверяет записи, одинаковый pack/instruction hash, отдельные файлы форм и их SHA-256, review conflicts/prior involvement, timestamps и декларации о blinding. Он не доказывает фактическую независимость людей; это контролирует координатор.

## Пакет реального пилота

Для реальной компании используйте:
- [Краткий паспорт и доказательства](synthetic-case-p001/CASE-BRIEF.md) как структуру, не как источник фактов;
- [шаблон оценки](synthetic-case-p001/assessment-template.csv);
- [реестр доказательств](synthetic-case-p001/evidence-register.csv) как шаблон описания источников;
- [протокол калибровки](../docs/23-diagnostic-calibration-pilot-protocol.md);
- компаратор `node tools/compare-pilot-assessments.js assessor-a.csv assessor-b.csv evidence-register.csv report.md`.

## Версионирование и целостность evidence pack

[Генератор SHA-256 манифеста](../tools/pilot-evidence-manifest.js) помогает зафиксировать состав пакета и проверить, что после передачи файлы не изменились.

```bash
node tools/pilot-evidence-manifest.js create pack/evidence-manifest.json pack/E01.csv pack/E02.csv pack/facts.csv
```

Команда `create` печатает SHA-256 самой ведомости. Координатор передаёт этот hash обоим оценщикам по доверенному каналу. Каждый оценщик проверяет его вместе с составом пакета:

**PowerShell**
```powershell
$trustedManifestHash = "ВСТАВЬТЕ_64_HEX_HASH_ОТ_КООРДИНАТОРА"
node .\tools\pilot-evidence-manifest.js verify .\pack\evidence-manifest.json $trustedManifestHash
```

**Linux/macOS**
```bash
TRUSTED_MANIFEST_SHA256="ВСТАВЬТЕ_64_HEX_HASH_ОТ_КООРДИНАТОРА"
node tools/pilot-evidence-manifest.js verify pack/evidence-manifest.json "$TRUSTED_MANIFEST_SHA256"
```

- Манифест записывает относительный путь, размер и SHA-256 каждого файла; его размер ограничен 10 MiB.
- Содержимое исходных файлов не копируется в манифест и не отправляется наружу.
- Пути вне рабочей папки, символические ссылки, дубликаты, конфликты только по регистру/Unicode NFC, управляющие символы, Windows-запрещённые символы, trailing dot/space, зарезервированные имена устройств и самовключение манифеста отклоняются.
- Хеширование использует открытый file descriptor и сравнивает идентичность/метаданные файла до и после чтения; `O_NOFOLLOW` применяется там, где поддерживается ОС.
- Проверка trusted hash и разбор JSON происходят по одним и тем же байтам манифеста.
- Hash подтверждает идентичность относительно доверенного манифеста, но не заменяет цифровую подпись и не подтверждает достоверность исходных данных.
- При изменении любого файла проверка завершается ошибкой; для изменений создаётся новая версия evidence pack.
- Запускайте команды в приватной рабочей папке с ограниченными правами; инструмент не изолирует от враждебного локального процесса с правом менять родительские каталоги.
- Не помещайте реальные файлы или манифест реального клиента в публичный GitHub.

## Подготовка реального пилота

- [Контрольные ворота реального пилота](REAL-PILOT-GATES.md)
- [Форма запуска реального пилота](templates/real-pilot-intake.md)
- [Запись согласия и обработки данных](templates/consent-and-data-handling-record.md)

## Перед реальным запуском

Нужны владелец компании, письменное согласие на конкретный периметр, согласованные участники, период, источники, режим доступа, сроки хранения и удаление рабочих копий. Без этого реальный пилот не начинается.
