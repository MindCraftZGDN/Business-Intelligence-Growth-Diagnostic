# План интеграции BI&GO Workbench v5 в интерфейс

**Статус:** проект интеграции; защищённый режим не реализован.  
**Базовый commit:** `3f6a8027eeace3ab27d0e090dcc479aed0d768bf`.  
**Связанные задачи:** Issue #9; PR #34–#37; спецификация `docs/27-workbench-v5-encrypted-storage-spec.md`.

> До завершения всех этапов Workbench v4 остаётся plaintext-приложением. Наличие crypto, IndexedDB, migration и session primitives не означает, что пользовательские данные защищены.

## 1. Фактическое состояние перед интеграцией

Текущая страница `tools/bi-go-workbench.html`:
- загружает `bigo-core.js` и один inline IIFE;
- синхронно вызывает `loadState()` при старте и читает `bigo_workbench_alpha_v4`/legacy localStorage;
- при ошибке чтения может сохранять исходную строку в recovery key;
- `save()` пишет полный объект состояния в `localStorage`;
- сразу привязывает обработчики, заполняет формы и вызывает `renderAll()`;
- экспорт JSON, импорт и reset работают непосредственно с legacy storage.

Это несовместимо с locked-by-default: даже если поверх добавить экран пароля, текущий bootstrap уже прочитал и отобразил plaintext. Поэтому интеграция должна начинаться не с добавления диалога, а с удаления синхронной загрузки и рендеринга из bootstrap.

## 2. Целевой принцип запуска

### 2.1 Locked shell — единственное начальное состояние

До успешного unlock/create:
- в DOM видны только заголовок, объяснение режима, форма unlock/create и безопасные статусы;
- секции диагностики/финансов/инициатив, вкладки, экспорт, импорт и reset скрыты или недоступны;
- `state` равен `null`; не создаются пустые бизнес-формы, привязанные к рабочему состоянию;
- не вызываются `normalizeState` на данных localStorage, `loadState`, `renderAll`, `renderOverview` или функции экспорта;
- не читаются legacy values. Разрешено только перечислить имена ключей/наличие legacy namespace для маршрутизации и fail-closed gate;
- если IndexedDB, Web Crypto, secure context или обязательные модули недоступны — protected UI не переходит в plaintext fallback.

Переход в рабочее состояние разрешён только после успешного `session.unlock()`, `session.createVault()` или завершённой opt-in migration, проверки схемы v5 и callback `onUnlocked`.

### 2.2 Явные пользовательские пути

**A. Уже есть v5 vault**
1. Открыть IndexedDB и прочитать только encrypted active envelope и migration markers.
2. Проверить наличие legacy/recovery/unknown `bigo_workbench_*` keys по именам; при конфликте показать блокирующее предупреждение, не открывать старый state и не удалять ничего.
3. Попросить парольную фразу.
4. Вызвать `session.unlock(passphrase)`; ошибку пароля и ошибку аутентификации показывать одним сообщением.
5. Только после `onUnlocked` назначить `state = session.getState()`, построить формы и вызвать `renderAll()`.
6. При отсутствии BroadcastChannel показать предупреждение о сниженной межвкладочной синхронизации; CAS остаётся обязательной защитой от lost update.

**B. Создание нового vault**
1. Разрешать только при отсутствии active vault, legacy values, recovery keys, unknown namespace keys и незавершённой migration.
2. Попросить длинную парольную фразу и подтверждение; пароль не сохранять и не помещать в URL/log/storage/channel.
3. Получить начальное состояние через `normalizeState(defaults)`, установить `schemaVersion: 5`, проверить `validateV5State`.
4. Вызвать `session.createVault(passphrase, state)`; после подтверждённой записи перейти к render.
5. Повторный клик/двойная отправка должны блокироваться UI, а состояние controller — оставаться источником истины.

**C. Миграция существующего v4**
1. Это отдельное явное действие «Перенести локальные данные v4 в защищённое хранилище», не автоматический fallback и не часть обычного unlock.
2. До чтения legacy value показать обязательные подтверждения: проверенная внешняя зашифрованная резервная копия и закрытие всех других вкладок/окон v4.
3. Попросить новую парольную фразу v5 и подтверждение; не использовать её для legacy backup.
4. Только после подтверждений прочитать точный source key/raw value, выполнить тем же `normalizeState()` путь, сравнить in-memory состояние и source snapshot через migration coordinator.
5. Вызвать `migrateV4ToV5` с точным raw source, нормализованным state, storage, backup/tab acknowledgements, DB и crypto/IDB dependencies.
6. Не показывать рабочие формы до успешной staging read-back, decrypt, schema validation и active promotion.
7. Если cleanup не завершился, оставить UI в recovery-only режиме: показать, что active vault уже promoted, legacy plaintext cleanup pending, не разрешать обычную работу и предложить только безопасный `resumeCleanup` после повторной аутентификации.
8. Не удалять recovery keys и unknown keys автоматически; coordinator обязан блокировать миграцию и требовать ручного разбора.
9. При отказе/сбое до promotion оставить v4 source untouched и предложить повтор/отмену. Не делать silent migration и не очищать исходник в `finally`.

## 3. Состояния UI и переходы

| Состояние | Что доступно | Допустимые переходы |
|---|---|---|
| `BOOTING` | только нейтральный loading shell | `LOCKED`, `UNAVAILABLE` |
| `UNAVAILABLE` | сообщение об отсутствии secure context/Web Crypto/IndexedDB; никаких данных | только после исправления окружения — reload |
| `LOCKED` | unlock, create (если безопасно), явный migration entry point | `UNLOCKING`, `CREATING`, `MIGRATING` |
| `UNLOCKING` | парольная форма disabled, progress/status | `UNLOCKED`, `LOCKED` |
| `CREATING` | create form disabled, progress/status | `UNLOCKED`, `LOCKED` |
| `MIGRATING` | только progress и понятный запрет закрывать вкладку | `UNLOCKED`, `RECOVERY_REQUIRED`, `LOCKED` |
| `UNLOCKED` | рабочие секции; save через session controller | `LOCKING`, `STALE`, `RECOVERY_REQUIRED` |
| `STALE` | read-only/lock notice; экспорт только явно предусмотренного encrypted draft, без перезаписи | после повторного unlock — `UNLOCKED` |
| `LOCKING` | скрыть/очистить DOM и форму, дождаться controller lock | `LOCKED` |
| `RECOVERY_REQUIRED` | только документированный recovery/cleanup путь | после подтверждённого recovery — `LOCKED` или `UNLOCKED` |
| `LOCKED` | очищенные формы, парольный экран | новый unlock/create/migration |

Все переходы должны быть централизованы; не разрешать произвольное присваивание UI state из event handlers.

## 4. Интеграционный контракт с существующим приложением

### 4.1 Persistence facade

Нельзя оставлять старые прямые записи localStorage в event handlers. Ввести один асинхронный persistence facade:
- `readWorkingState()` — только из разблокированной session;
- `commitWorkingState(next)` — schema validate, clone snapshot, вызвать session save и обработать conflict/failure;
- `lockAndClearUI(reason)` — остановить ввод, очистить все чувствительные поля/DOM, затем lock controller и проверить итоговый статус;
- `renderUnlockedState(state)` — единственная точка первого render после успешного перехода в UNLOCKED.

Каждый обработчик, который сейчас вызывает `save()`, должен перейти на facade. Если перевод всех действий на async persistence не закончен, feature flag protected mode не может включаться.

### 4.2 Асинхронные операции и черновики

- Перед commit клонировать immutable snapshot v5; не передавать изменяемый объект DOM/model дальше.
- Пока save выполняется, сериализовать commits или использовать очередь с явной revision; не запускать параллельные save с одним draft.
- При CAS conflict перевести UI в `STALE`, не перетирать чужую revision, сохранить локальный unsaved draft только в памяти до lock/recovery decision.
- Ошибка quota/transaction/crypto не должна показывать «сохранено». Показывать точный статус и дать экспортировать только зашифрованный draft до lock, если он ещё доступен.
- При lock warning заранее показать countdown и дать завершить/отменить текущую операцию; сам warning не блокирует session.
- На idle/absolute timeout, manual lock, remote lock и page lifecycle lock очищать state references и DOM; callback `hadUnsavedChanges` должен показать пользователю факт несохранённого черновика до окончательного удаления DOM.
- Не обещать zeroization RAM: очистка JS references и DOM — best effort.

### 4.3 Экспорт и импорт

- Plain JSON export/import должен быть отключён в protected mode либо получить отдельное явное предупреждение о plaintext disclosure и подтверждение перед каждым использованием. Безопасный default — отключить.
- Encrypted backup/import остаётся доступен только после unlock; его формат и crypto path должны быть едиными с проверенным crypto module, но backup не подменяет live encrypted storage.
- CSV export может содержать коммерческие данные в открытом виде; требовать явное предупреждение/подтверждение и не запускать его из locked/stale state.
- Reset не удаляет автоматически active vault, migration marker или legacy recovery evidence; нужен отдельный destructive flow с подтверждением и recovery plan.

## 5. Безопасность и жизненный цикл страницы

- Добавить CSP/XSS review до объявления protected mode доступным для реальных данных. Не инлайнить пользовательские значения в HTML/JS; продолжать безопасный text rendering и escaping.
- Проверить `pagehide`, `visibilitychange`, BFCache `pageshow`, tab duplication и browser restore. Решить, должна ли вкладка блокироваться на pagehide; не полагаться только на unload.
- При потере IndexedDB connection, `versionchange`, blocked upgrade или storage deletion переводить UI в fail-closed state.
- Проверить доступность на клавиатуре и screen readers: focus trap в password dialog, status/live region, отсутствие скрытых доступных бизнес-значений в locked state.
- Парольные input values очищать сразу после завершения derivation/операции; не сохранять пароль в переменных приложения дольше необходимого.
- Не передавать state, draft, password, CryptoKey или plaintext через BroadcastChannel, logs, analytics или URL.
- Не использовать общий channel name без database scope; проверять `crossTabAvailable` и не трактовать отсутствие канала как отсутствие конкурирующей вкладки.

## 6. Обязательные негативные и recovery tests

### Locked bootstrap
- загрузка страницы при заполненном v4 localStorage: ни одного чтения value до migration intent, никакого рендера/утечки в DOM;
- заполненные recovery/unknown keys блокируют create, unlock и migration согласно policy;
- нет secure context, Web Crypto или IndexedDB: fail closed, никаких plaintext fallback;
- до unlock кнопки export/import/reset/CSV и все рабочие поля недоступны;
- проверка DOM, accessibility tree и localStorage spy на отсутствие бизнес payload.

### Unlock/create/migration
- правильный/неправильный пароль, повреждённый envelope, неверная revision/AAD;
- active vault absent/present, staging orphan, cleanupPending marker;
- migration отказана до согласия, backup ack false, legacy-tab ack false, source changed между capture и cleanup;
- crash injection после staging write, read-back, promotion, каждого удаления legacy key и до marker clear;
- QuotaExceeded, IDB Abort, transaction blocked, database versionchange, tab close/reload на каждом migration step;
- после cleanupPending UI не раскрывает состояние обычным рабочим экраном и не разрешает обычный save;
- wrong passphrase при resumeCleanup не удаляет source keys.

### Session/UI
- manual lock, idle warning, idle lock, absolute warning/lock, remote lock;
- remote lock очищает обе вкладки; локальная вкладка не может сохранить после remote lock;
- CAS conflict: ровно один writer выигрывает, stale UI не перезаписывает данные;
- save race с lock, save race с pagehide, повторная отправка формы;
- несохранённый draft получает предупреждение, не восстанавливается после lock автоматически;
- focus/keyboard/screen-reader тесты для locked shell и диалогов.

### Данные и recovery
- полный v4→v5 migration round-trip: canonical compare до/после и проверка всех полей/IDs;
- export encrypted backup → clear test DB → import → unlock → state equality;
- corrupted backup, wrong passphrase, truncated ciphertext, duplicate IDs, malformed schema;
- очистка всех известных plaintext keys подтверждена независимым storage scan; unknown keys остаются нетронутыми и блокируют завершение.

## 7. Разбиение реализации на PR

1. **UI shell / locked bootstrap** — отдельная оболочка и запрет v4 load/render, без включения миграции и без сохранения данных. Добавить тест, который доказывает нулевое чтение legacy values и отсутствие рендера при первом открытии.
2. **Persistence facade + state adapter** — единый async save path, v5 schema conversion, убрать прямой localStorage write из каждого обработчика. Пока оставить protected mode недоступным до завершения всех handlers.
3. **Create/unlock/lock UI** — подключить IDB/crypto/session, lifecycle, timers, remote lock и очистку DOM.
4. **Opt-in migration UX** — backup/tab confirmations, source capture, coordinator, cleanupPending recovery screen, failure injection.
5. **Encrypted backup/import + data export policy** — отдельная поверхность с ясным plaintext disclosure и негативными тестами.
6. **Security gate** — CSP/XSS review, threat-model review, независимый security review, accessibility и browser recovery drill.
7. **Release gate** — только после успешного полного acceptance matrix разрешать protected mode для реальных данных; отдельно описать ограничения и процедуру восстановления.

## 8. Критерии готовности

Protected mode нельзя включать и нельзя маркировать «защищено», пока одновременно не выполнено:
- locked bootstrap не читает и не отображает plaintext;
- нет обходного пути записи в localStorage;
- все операции идут через encrypted IndexedDB + revision CAS;
- create/unlock/manual/idle/absolute/remote lock корректны и очищают UI;
- migration и cleanup/recovery выдерживают failure injection;
- encrypted backup restore drill прошёл на чистой базе;
- неизвестные/recovery keys не удаляются молча;
- CSP/XSS и независимый threat-model/security review закрыты;
- Chromium/Firefox/WebKit/Windows и accessibility tests зелёные;
- в интерфейсе, README и документации нет завышенных обещаний защиты.

До этого момента существующий v4 localStorage остаётся plaintext и не подходит для чувствительных данных.
