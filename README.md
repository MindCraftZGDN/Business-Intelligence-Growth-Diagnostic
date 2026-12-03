# BI&GO — система диагностики, стратегии и развития бизнеса

**Рабочее название:** Business Intelligence & Growth Operating System  
**Версия методологии:** 0.2.0-alpha  
**Статус:** формирование методологии и проверка на практических кейсах  
**Язык основной документации:** русский

## Что это

BI&GO — проектируемая методология, которая помогает собственнику и команде:

1. Понять, как устроен бизнес и где возникают потери или ограничения.
2. Отделить факты от предположений и симптомов от первопричин.
3. Определить наиболее ценные возможности развития.
4. Проверить экономику и реализуемость инициатив.
5. Выбрать стратегические приоритеты.
6. Организовать изменения и измерить фактический результат.

BI&GO не является готовым программным продуктом, сертифицированным стандартом или гарантией финансового результата. Это развиваемая практическая система: методология, набор документов, шаблонов, аналитических моделей и правил исполнения.

## Основной цикл

**SCAN → DIAGNOSE → IDENTIFY → STRATEGIZE → DESIGN → EXECUTE → MEASURE**

| Этап | Смысл | Результат |
|---|---|---|
| SCAN | Сбор информации о компании и контексте | Карта компании и источников данных |
| DIAGNOSE | Анализ экономики, клиентов, коммерции и операций | Диагноз и реестр подтверждений |
| IDENTIFY | Поиск ограничений и возможностей | Карта возможностей |
| STRATEGIZE | Выбор направления и приоритетов | Стратегические решения |
| DESIGN | Проектирование изменений | Бизнес-кейсы и планы инициатив |
| EXECUTE | Организация внедрения | Реализованные изменения |
| MEASURE | Проверка эффекта | Отчёт о результатах и следующий цикл |

## Навигация по документации

- [Паспорт проекта и принципы](docs/00-project-charter.md)
- [Модель роли и компетенций](docs/01-role-and-competencies.md)
- [BI&GO Diagnostic — диагностика бизнеса](docs/02-diagnostic-methodology.md)
- [Strategy & Growth Engine — стратегия и рост](docs/03-strategy-growth-engine.md)
- [Execution & Transformation — исполнение изменений](docs/04-execution-transformation.md)
- [Финансы и словарь метрик](docs/05-finance-and-metrics.md)
- [AI Transformation и управление рисками](docs/06-ai-transformation.md)
- [Доказательность и контроль качества](docs/07-evidence-and-quality.md)
- [Форматы работы и 90-дневный цикл](docs/08-engagement-models.md)
- [Профессиональная программа развития](docs/09-capability-development.md)
- [Ретроспектива и улучшения](docs/13-retrospective-and-improvements.md)
- [Модульная диагностика](docs/15-modular-diagnostic-architecture.md)
- [Управление бизнес-выгодами](docs/14-benefits-realization.md)
- [Качество Workbench и управление данными](docs/16-product-quality-and-data-governance.md)
- [Обезличенные пилотные сценарии](docs/17-anonymized-pilot-patterns.md)
- [Отраслевые операционные модули](docs/18-operational-data-modules.md)
- [Рабочая книга Excel 0.2.0-alpha](docs/19-excel-workbook.md)
- [Импорт JSON и полнота финансовых данных Workbench](docs/20-json-import-and-finance-readiness.md)
- [Автономный BI&GO Workbench](tools/bi-go-workbench.html) — интерактивный прототип
- [Расчётное ядро](tools/bigo-core.js)
- [Регрессионные тесты расчётного ядра](tests/core.test.js)
- [Тест синтаксиса Workbench](tests/workbench-syntax.test.js)
- [Проверки публичного репозитория](tests/repository-hygiene.test.js)
- [Браузерные E2E-тесты Workbench](tests/workbench-browser.test.js)
- [Совместимость, доступность, мобильный режим и шифрование резервных копий](docs/21-browser-accessibility-and-recovery.md)
- [Протокол пилотной калибровки диагностики](docs/23-diagnostic-calibration-pilot-protocol.md)
- [Пакет первого двойного пилота и синтетический dry-run](pilots/README.md)
- [Компаратор независимых оценок](tools/compare-pilot-assessments.js) — требует две формы и реестр доказательств.
- [Калибровка приоритизации возможностей](docs/24-prioritization-calibration-and-pilot.md)
- [Компаратор синтетической приоритизации](tools/report-pilot-prioritization.js)
- [Компаратор двух независимых приоритизационных оценок](tools/compare-pilot-prioritization.js)
- [A/B-шаблон приоритизации с frozen evidence pack SHA-256](pilots/templates/independent-opportunity-prioritization-template.csv)
- [Тесты двойной приоритизации](tests/pilot-prioritization-comparison.test.js)
- [Тесты приоритизации](tests/pilot-prioritization.test.js)
- [Манифест состава evidence pack и SHA-256](tools/pilot-evidence-manifest.js)
- [Тесты манифеста evidence pack](tests/pilot-evidence-manifest.test.js)
- [Тесты компаратора пилота](tests/pilot-comparison.test.js)
- [Модель угроз и проект защиты локальных данных](docs/22-local-data-threat-model-and-session-lock-design.md) — архитектурный проект, не реализовано
- [GitHub Actions — проверка качества](.github/workflows/quality.yml)
- [Описание Workbench](docs/11-workbench-prototype.md)
- [Шаблон первичной диагностики](templates/diagnostic-intake.md)
- [Табличные шаблоны и словарь KPI](docs/12-data-templates.md)
- [CSV: диагностика](templates/diagnostic-register.csv)
- [CSV: возможности](templates/opportunity-register.csv)
- [CSV: инициативы](templates/initiative-register.csv)
- [CSV: словарь KPI](templates/kpi-dictionary.csv)
- [Отраслевые модули и CSV-шаблоны](templates/modules/README.md)
- [CSV: реестр выгод](templates/benefit-register.csv)
- [CSV: реестр рисков](templates/risk-register.csv)
- [Карточка бизнес-возможности](templates/opportunity-card.md)
- [Карточка эксперимента](templates/experiment-card.md)
- [Реестр инициатив](templates/initiative-register.md)
- [Проверка методологии и выпуск версий](docs/10-validation-and-release.md)
- [Источники и профессиональные ориентиры](references/README.md)

## Принципы

1. Сначала факты, затем интерпретация и решение.
2. Каждое существенное утверждение имеет источник, дату и уровень уверенности.
3. Не путать выручку, прибыль, денежный поток и маржинальный доход.
4. Не масштабировать процесс, пока не проверена его работоспособность.
5. Не внедрять технологию без бизнес-проблемы и владельца результата.
6. Не обещать эффект, который не подтверждён данными.
7. Ясно отделять собственную ответственность от работы команды и подрядчиков.
8. Учитывать риск, безопасность данных, право и отраслевые ограничения.
9. Сохранять решения, допущения, изменения и результаты в документации.
10. Останавливать инициативы, если гипотеза не подтверждается или экономика не сходится.

## Границы проекта

BI&GO помогает структурировать управленческий анализ и реализацию изменений. Методология не заменяет аудитора, бухгалтера, юриста, налогового консультанта, специалиста по информационной безопасности, отраслевого инженера или лицензированного финансового специалиста.

## Текущий статус и ограничения

- Методология находится на стадии alpha.
- Шкалы оценки и веса являются рабочими гипотезами и должны проверяться на кейсах.
- Шаблоны предназначены для адаптации под размер, отрасль и зрелость компании.
- Иллюстративные расчёты не являются прогнозами конкретного бизнеса.
- Публичный репозиторий не должен содержать персональные данные, резюме, результаты личностных тестов, пароли, токены, коммерческие тайны и клиентские выгрузки.

## Реальный двойной пилот

- [Процедура custody и проверка независимости двух оценщиков](docs/25-independent-assessment-custody.md)
- [Валидатор custody register](tools/validate-independent-assessment-run.js)
- [Единая проверка custody + A/B comparison](tools/run-frozen-assessment-comparison.js)
- [Шаблон custody register](pilots/templates/independent-assessment-custody-template.csv)

## Проверки разработки

Расчётное ядро, синтаксис Workbench и гигиена репозитория проверяются через Node.js test runner: `node --test tests/*.test.js`. GitHub Actions запускает тот же набор на Node.js 22 и 24.

## Как развивать проект

Каждое изменение методологии должно содержать:
- какую проблему оно решает;
- на каком опыте или источнике основано;
- что именно изменено;
- как проверить улучшение;
- какие ограничения остаются.

Подробности — в [паспорте проекта](docs/00-project-charter.md) и правилах [доказательности](docs/07-evidence-and-quality.md).


### Браузерные end-to-end проверки

Отдельные задачи GitHub Actions запускают Workbench в Chromium, Firefox и WebKit; в каждом движке проверяются:
- различие пустых финансовых полей и явно введённого нуля;
- корректность JSON-экспорта схемы v4;
- сохранение состояния после перезагрузки;
- миграцию резервной копии v3;
- отказ от некорректного импорта без потери текущих данных;
- восстановление исходного текста повреждённого локального хранилища;
- клавиатурную навигацию по вкладкам;
- автоматический аудит WCAG 2.2 AA через axe-core;
- полный цикл экспорта и последующего импорта JSON-резервной копии;
- шифрование резервной копии, обнаружение изменённого шифротекста и отказ при неверной парольной фразе;
- безопасное отображение импортированных HTML-строк как текста в диагностике, возможностях, инициативах и журнале решений;
- адаптацию к мобильным экранам шириной 320 и 360 px.

Локальный запуск на Node.js 24: установите инструменты командой `npm install --no-save --no-package-lock --no-audit --no-fund playwright@1.65.2 axe-core@4.14.1`, затем нужный движок: `npx playwright install --only-shell chromium`, `npx playwright install firefox` или для WebKit — сначала `npx playwright install-deps webkit`, затем `npx playwright install webkit` и выполните `node --test tests/workbench-browser.test.js`. Быстрый набор `node --test tests/*.test.js` пропускает браузерные сценарии, когда Playwright не установлен.


Реальный двойной пилот дополнительно требует, чтобы файл evidence register, используемый компаратором, был включён в тот же frozen evidence manifest; это проверяется командой custody validator.


## Единая команда проверки и сравнения

Для реального оценивания предпочтительнее запускать оркестратор, а не по отдельности валидатор и компаратор. Он проверяет custody register, frozen manifest, точные байты реестра и формы A/B, а затем передаёт в компаратор именно те байты, которые прошли проверки. Повторный ввод пути к evidence register после проверки не требуется.

Диагностика девяти областей:
```bash
node tools/run-frozen-assessment-comparison.js diagnostic \
  assessment-custody.csv \
  assessor-instructions.md \
  pack/evidence-manifest.json \
  "$TRUSTED_MANIFEST_SHA256" \
  "$TRUSTED_CUSTODY_SHA256" \
  pack/evidence-register.csv \
  diagnostic-comparison.md
```

Приоритизация возможностей:
```bash
node tools/run-frozen-assessment-comparison.js prioritization \
  assessment-custody.csv \
  assessor-instructions.md \
  pack/evidence-manifest.json \
  "$TRUSTED_MANIFEST_SHA256" \
  "$TRUSTED_CUSTODY_SHA256" \
  pack/evidence-register.csv \
  prioritization-comparison.md
```

Оркестратор повторно сверяет SHA-256 формы после чтения, подтверждает физическую раздельность A/B, проверяет что opportunity forms содержат тот же manifest hash, и создаёт новый отчёт только если все проверки завершились успешно. Существующий отчёт не перезаписывается. Все файлы остаются в текущей приватной рабочей папке.


## Локальная подготовка реального пилота

Создать приватную рабочую папку вне клона публичного репозитория:

```bash
node tools/init-private-pilot-workspace.js "/existing-parent/private/BI-GO-Pilot"
```

Родительский каталог должен существовать. Генератор копирует только формы и инструкции, создаёт локальный .gitignore, использует POSIX permissions 0700/0600 и отказывается создавать workspace внутри клона репозитория или поверх существующей папки. На Windows нужно отдельно проверить NTFS ACL. .gitignore не является шифрованием или разграничением доступа; не предоставляйте оценщикам общий доступ к обеим папкам submissions.
