# BI&GO Workbench v5 — спецификация защищённого локального хранилища

**Статус:** частично реализовано изолированными модулями; защищённый Workbench UI не подключён.  
**Основа:** Workbench v0.2.0-alpha / схема v4.  
**Исходный commit:** `2f09d6198da20a005ac93f559cd2c6a9fb8cbccf`.  
**Связанные задачи:** Issue #9; review `docs/26-workbench-local-storage-threat-model-review.md`.

> До появления реализации и прохождения приёмочных тестов localStorage v4 остаётся plaintext. Нельзя показывать статус «защищено» только потому, что создана зашифрованная резервная копия.

## 1. Решение и границы

### 1.1 Предлагаемое целевое решение

- Хранить постоянную рабочую запись только в **IndexedDB** как аутентифицированный ciphertext envelope.
- Шифровать полезную нагрузку AES-256-GCM.
- Получать неэкспортируемый ключ из парольной фразы через PBKDF2-HMAC-SHA-256.
- Держать ключ и расшифрованное состояние только в памяти активной разблокированной вкладки.
- Выполнять compare-and-swap по номеру ревизии внутри одной IndexedDB read-write transaction.
- Перед отображением состояния проверять envelope, расшифровывать и валидировать схему.
- Поддерживать явную блокировку, idle/absolute timeout и сигнал блокировки между вкладками.
- Мигрировать v4 только по явному согласию, с проверенной staging-записью и последующей очисткой всех известных plaintext keys.

IndexedDB — это транзакционное хранилище, а не шифрование. Конфиденциальность обеспечивает только шифрование полезной нагрузки до записи.

### 1.2 Что защищаем

Целевая гарантия:
- скопированный закрытый профиль браузера/файл базы не должен раскрывать диагностику, финансы, заметки, инициативы и решения без парольной фразы;
- заблокированная вкладка не должна показывать рабочие значения;
- изменение ciphertext или аутентифицируемых метаданных должно приводить к отказу расшифрования;
- параллельная запись из двух вкладок не должна молча терять изменения.

### 1.3 Что не обещаем

Не защищаем:
- XSS или вредоносный JavaScript того же origin во время разблокированной сессии;
- вредоносные расширения, malware/keylogger, скомпрометированный браузер или ОС;
- локального администратора, SYSTEM или физический доступ к уже разблокированному устройству;
- DOM, RAM, буфер обмена, скриншоты, экспортированные файлы и другие каналы, используемые после разблокировки;
- серверную идентификацию, удалённый logout, отзыв сессии, синхронизацию, роли или межустройственный доступ.

Клиентская блокировка — локальный барьер, не серверная аутентификация. Очистка ссылок на ключ в JavaScript не гарантирует zeroization RAM.

## 2. Предусловия окружения

Protected mode активируется только при выполнении всех условий:
- `window.isSecureContext === true`;
- доступен `crypto.subtle`;
- доступен IndexedDB;
- обязательные API успешно проходят начальный self-test и минимальный round-trip;
- схема хранилища поддерживается текущей версией приложения.

Если условие не выполнено, protected mode должен быть недоступен. Workbench может остаться в старом alpha-режиме с постоянным заметным предупреждением о plaintext. Запрещено бесшумно fallback-переходить из v5 в v4.

Web Crypto API доступен в secure contexts и требует аккуратного управления ключами; сама библиотека примитивов не делает схему безопасной без корректного дизайна. См. MDN Web Crypto API в разделе 11.

Поддерживаемые способы запуска должны быть явно перечислены после браузерных тестов. Нельзя предполагать, что прямое открытие `file://` одинаково работает во всех браузерах. Поддержка HTTPS/localhost должна быть проверена на целевых браузерах и платформах.

## 3. Криптографический контракт

### 3.1 Envelope v1

Предлагаемый формат постоянной записи:

```json
{
  "format": "bigo-encrypted-vault",
  "envelopeVersion": 1,
  "vaultId": "base64url-random-128-bit-id",
  "revision": 17,
  "schemaVersion": 5,
  "kdf": {
    "name": "PBKDF2",
    "hash": "SHA-256",
    "iterations": 600000,
    "salt": "base64-16-random-bytes"
  },
  "cipher": {
    "name": "AES-GCM",
    "keyLength": 256,
    "tagLength": 128,
    "iv": "base64-12-random-bytes"
  },
  "ciphertext": "base64-authenticated-ciphertext"
}
```

В IndexedDB хранится envelope и только несекретные управляющие данные. Сам payload до записи должен быть зашифрован. Запрещено сохранять alongside envelope:
- исходную парольную фразу;
- производный ключ/CryptoKey;
- plaintext JSON;
- диагностические поля/заметки/финансовые значения;
- расшифрованный recovery snapshot;
- ключи или секреты в metadata, индексах, журналах, URL или межвкладочных сообщениях.

### 3.2 KDF

Первый профиль:
- PBKDF2-HMAC-SHA-256;
- 600 000 итераций как стартовый параметр;
- salt 16 случайных байт на каждый новый vault/новую парольную фразу;
- производный AES-256 ключ, `extractable=false`, usages только `encrypt` и `decrypt`.

OWASP Password Storage Cheat Sheet указывает 600 000 итераций PBKDF2-HMAC-SHA-256 как рекомендуемый work factor для сценариев, где требуется PBKDF2 (в частности, при FIPS-ограничениях). Это не означает, что BI&GO или браузерный runtime сертифицированы FIPS. В OWASP также рекомендуется Argon2id как предпочтительный вариант общего назначения; Web Crypto API не предоставляет встроенный Argon2id, поэтому алгоритм v1 — компромисс совместимости, а не универсальный идеал.

Параметры KDF должны иметь версию и жёсткие границы до выполнения вычислений. В v1 принимаются только известные алгоритм/хэш/число итераций; произвольное число итераций из повреждённой записи нельзя передавать напрямую в KDF.

**UX парольной фразы:**
- минимум 16 символов как продуктовый порог, не как доказательство энтропии;
- рекомендовать длинную уникальную случайную фразу/несколько случайных слов из менеджера паролей;
- объяснить, что пароль нельзя восстановить службой поддержки;
- не заявлять, что простая фраза с повторяющимися словами автоматически надёжна;
- пароль не попадает в persistent storage, логи, URL, каналы сообщений или аналитические события.

Число итераций нужно измерить на минимально поддерживаемых устройствах и затем версионировать. Снижение work factor не должно происходить автоматически и незаметно.

### 3.3 AES-GCM

- AES-256-GCM;
- 96-bit IV (12 random bytes) для каждой операции шифрования;
- authentication tag 128 бит;
- для каждого ciphertext под тем же ключом создаётся новый IV; повторное использование пары (key, IV) запрещено;
- новый vault/смена парольной фразы создаёт новый salt и производный ключ.

В Additional Authenticated Data (AAD) включается канонически сериализованный header: `format`, `envelopeVersion`, `vaultId`, `revision`, `schemaVersion`, KDF metadata, cipher metadata и IV. Изменение любого из этих полей должно ломать проверку authentication tag. Канонизация и порядок полей должны быть тестируемыми и однозначными.

Документация Web Crypto указывает, что IV для AES-GCM должен быть уникальным для каждого шифрования с данным ключом; 96 бит — рекомендуемый размер. AAD позволяет аутентифицировать открытые метаданные вместе с ciphertext.

### 3.4 Управление ключом и памятью

- Парольная фраза считывается из password input, преобразуется в байты и используется для derivation.
- Производный ключ создаётся неэкспортируемым.
- Не сохранять пароль или CryptoKey в localStorage, IndexedDB, sessionStorage, Cache API, URL, DOM после закрытия диалога, логах или BroadcastChannel.
- Не отправлять пароль и ключ в Web Worker, если worker не является частью отдельно проверенного дизайна.
- После использования очищать password input, локальные массивы байтов — насколько возможно, отбрасывать ссылки на CryptoKey и decrypted state.
- Не утверждать, что строки JS, браузерный heap или RAM гарантированно затёрты.
- При блокировке очистить отображаемые пользовательские поля и динамически сгенерированный DOM, скрыть рабочие разделы и удалить ссылки приложения на состояние/ключ до последующей разблокировки.

## 4. IndexedDB: схема и операции

### 4.1 База и stores

Предлагаемая база: `bigo-workbench-v5` (версия схемы IndexedDB 1).

Object stores:
- `vault` — записи `active` и необязательная `staging`; полезная нагрузка только ciphertext envelope.
- `control` — несекретный migration marker / версия формата / флаг `cleanupPending`; никаких полей состояния бизнеса.

Любое изменение структуры базы — через `versionchange` transaction. При открытии более новой или неизвестной версии приложение должно отказать с понятным сообщением и не сбрасывать базу автоматически.

### 4.2 Save protocol / защита от гонок

Номер ревизии находится в envelope и аутентифицируется через AAD.

1. Вкладка держит в памяти `vaultId` и `expectedRevision`.
2. Перед сохранением формируется immutable snapshot текущего состояния.
3. Шифрование выполняется **до открытия IndexedDB transaction**. Нельзя ожидать Web Crypto внутри транзакции: IndexedDB transaction может завершиться, если асинхронная crypto-операция оставит её без активных запросов.
4. Создаётся envelope с `revision = expectedRevision + 1`, новым IV и AAD, содержащим эту ревизию.
5. Открывается одна `readwrite` transaction по `vault`; в callbacks IndexedDB читается активная запись.
6. Если `vaultId` или revision отличается от ожидаемого — transaction abort, приложение переходит в Conflict state и не перезаписывает запись.
7. Если совпадает — в той же transaction записывается новый active envelope.
8. Только после события `transaction.complete` интерфейс подтверждает сохранение и обновляет локальную ревизию.

Read-write transactions с пересекающимся scope сериализуют записи одного object store; compare-and-swap реализуется чтением и условной записью в **одной** transaction. BroadcastChannel используется для раннего уведомления, но не считается источником истины: правильность обеспечивается сравнением revision внутри transaction.

### 4.3 Конфликт двух вкладок

При получении revision update:
- вкладка не должна автоматически заменять свой in-memory state;
- новые сохранения временно блокируются;
- пользователю показывается конфликт и доступные действия: экспортировать локальный черновик в отдельный зашифрованный backup, загрузить последнюю ревизию после подтверждения или выполнить ручное восстановление;
- автоматический semantic merge в первой версии не делается;
- отсутствие BroadcastChannel не снимает защиту: перед каждой записью проверяется revision в IndexedDB; при возвращении вкладки из background выполняется refresh revision.

Сообщения BroadcastChannel содержат только тип события, vaultId и revision. Никаких бизнес-значений, паролей, ключей или decrypted JSON.

### 4.4 Quota, abort и read-back

- При `QuotaExceededError`, `AbortError`, `UnknownError` или read-back mismatch активная запись остаётся прежней.
- UI показывает постоянный unsaved/error state, пока запись не сохранена или черновик не экспортирован.
- В памяти можно оставить черновик, но пользователь должен видеть, что он не persisted; перед reload/close показывается предупреждение.
- Нельзя сообщать «сохранено» до transaction complete.
- После критической смены vault/миграции выполняется отдельное read-back и расшифровка активной записи.
- `navigator.storage.estimate()` может использоваться для предупреждения о нехватке места, но это оценка, не гарантия записи.
- `navigator.storage.persist()` можно попросить как дополнительную меру, но нельзя считать, что browser storage всегда будет защищено от eviction.

Ограничение платформы: завершённая IndexedDB transaction не равна универсальной гарантии физического flush на диск. У браузеров могут быть relaxed durability режимы. Для значимых данных обязательны отдельные проверенные резервные копии и системное шифрование устройства.

## 5. Миграция v4 → v5

Миграция opt-in. До старта пользователь должен понять: после очистки plaintext-копий потерянный пароль без внешней зашифрованной копии означает потерю данных.

### 5.1 Предварительные условия

- Пользователь подтверждает, что экспортировал зашифрованную резервную копию и сохранил пароль отдельно. Браузер не может достоверно подтвердить, что файл реально сохранён на другой носитель; UX должен честно попросить пользователя проверить скачанный файл.
- Все остальные вкладки/окна Workbench закрыты. Старая версия v4 не использует новый transaction protocol, поэтому одна новая вкладка не может полностью контролировать одновременную запись от уже открытого старого приложения.
- Приложение проверяет IndexedDB/Web Crypto/secure context и доступность всех известных localStorage keys.
- До начала миграции не должно быть recovery keys с префиксом `bigo_workbench_recovery_backup_`: они могут содержать единственную копию повреждённых данных, не вошедших в нормализованное состояние. Такие ключи требуют отдельного восстановления/экспорта и не удаляются мигратором автоматически.
- Неизвестные ключи `bigo_workbench_*` также блокируют миграцию и требуют ручной классификации.
- При невозможности завершить preflight миграция не начинается.
- `schemaVersion`, если присутствует в raw source, должна быть целым числом 1–4; только отсутствие поля трактуется как legacy v1. Переданный in-memory state сверяется с повторной нормализацией того же raw source.

### 5.2 Последовательность

1. Заморозить ввод и создать snapshot v4 из валидного активного ключа. Передать исходный raw JSON и ту же функцию `normalizeState()`, повторно нормализовать raw и сравнить с in-memory state. Если нормализатор генерирует случайные IDs для legacy элементов без ID, маскировать при сравнении только эти IDs; остальные поля должны совпасть. Исходные значения не меняются.
2. Показать подтверждение и получить парольную фразу дважды.
3. Создать новый vaultId, salt, key и первый envelope v5 с revision 1.
4. Записать candidate в `staging` transaction.
5. Отдельно прочитать staging из IndexedDB, расшифровать, проверить AAD, валидировать payload как схему v5 и сравнить нормализованный результат со snapshot.
6. До promotion сформировать cleanup manifest с точным snapshot всех четырёх ключей v4/v3/v2/v1 (значение или null). Зашифровать его тем же vault key отдельным envelope с revision 2.
7. В одной `readwrite` transaction переключить `active` на проверенный envelope, удалить staging и записать `cleanupPending=true` вместе с **encrypted cleanup-manifest envelope** в `control`. Ни исходные значения, ни plaintext manifest в IndexedDB не записывать.
8. Повторно прочитать active, расшифровать и валидировать; повторно расшифровать cleanup manifest.
9. Перед удалением сверить каждый текущий ключ с исходным snapshot. Удалять только неизменившиеся значения; отсутствующие ключи считать уже очищенными. Если значение изменилось или появился новый recovery/unknown key — остановить очистку, сохранить marker и не удалять конфликтующую запись.
10. После удаления повторно проверить отсутствие всех четырёх legacy keys и отсутствие recovery/unknown keys. Только затем очистить `cleanupPending` и удалить encrypted cleanup manifest вместе с control marker.
11. Только после подтверждённого marker removal разрешено разблокировать protected UI.

Если шаги 4–7 не завершены, существующие plaintext v4 данные не удалять. Если шаг 8/9 не завершился, vault остаётся locked и приложение предлагает безопасно повторить cleanup. Не показывать защищённый режим, пока plaintext keys остались.

### 5.3 Аварийное восстановление

| Момент сбоя | Ожидаемое состояние при следующем запуске |
|---|---|
| До создания staging | Исходный v4 остаётся активным; миграция не начата |
| Staging записан, active не переключён | v4 остаётся источником; после явного подтверждения staging удаляется атомарной transaction, которая одновременно проверяет отсутствие active vault и cleanup marker |
| Active v5 переключён, cleanup pending | Не показывать рабочие данные; после ввода пароля проверить active envelope и расшифровать encrypted cleanup manifest |
| Часть legacy keys удалена | При повторе missing keys принимаются как уже удалённые; оставшиеся удаляются только при точном совпадении с encrypted snapshot |
| Legacy key изменён старой вкладкой после snapshot | Не удалять новое значение; оставить cleanup marker, показать conflict и потребовать ручного разрешения |
| Recovery backup key появился или остался | Не удалять его автоматически; marker остаётся, требуется отдельное восстановление/экспорт |
| Cleanup подтверждён | Только v5 ciphertext является активным локальным хранилищем; encrypted cleanup manifest удалён вместе с marker |
| Active v5 не проходит дешифровку/валидацию | Не сбрасывать базу; сообщить о повреждении и предложить восстановление из внешнего encrypted backup |

После успешного удаления legacy plaintext автоматического rollback к v4 нет. Восстановление выполняется только из внешней зашифрованной копии.

Отдельный риск — вкладка старой версии v4, которая пережила миграцию и снова записывает legacy key. В v5 при старте и перед разблокировкой проверять появление любых известных legacy keys. При обнаружении — не показывать данные как protected и не удалять подозрительную новую запись молча; перейти в conflict/recovery flow и потребовать закрыть старые вкладки.

**Ограничение localStorage:** API не предоставляет атомарную операцию compare-and-delete. Мигратор сверяет исходное значение перед удалением и делает повторную проверку после очистки, но не может математически исключить запись старой вкладки между последним чтением и `removeItem()` в другом процессе браузера. Поэтому закрытие всех v4 вкладок — обязательное условие, а после миграции требуется аудит legacy keys при каждом старте/разблокировке. Нельзя заявлять абсолютную защиту от concurrently running старой вкладки.

## 6. Unlock, lock и межвкладочная синхронизация

### 6.1 Unlock

- UI стартует locked; до успешной расшифровки и schema validation данные не рисуются.
- Парольная фраза вводится в password input, после derivation input немедленно очищается.
- Приложение валидирует envelope header до затратного KDF; неподдерживаемые версии и диапазоны параметров отклоняются.
- После decrypt проверяется AES-GCM tag, UTF-8, JSON, schemaVersion и структура.
- Только после полного успеха state становится активным и renderAll вызывается один раз.
- Неверный пароль, tampering, unsupported version и schema error не меняют persistent active record.

### 6.2 Lock

Стартовые UX значения, подлежащие пилотной проверке:
- idle timeout — 15 минут;
- absolute unlocked session — 8 часов;
- явная команда «Заблокировать сейчас»;
- перепроверка времени при `visibilitychange` и возврате из background;
- предупреждение до idle lock, если браузер активен.

При lock:
1. прекратить новые saves;
2. отменить/дождаться активной операции согласно явно описанному состоянию; не запускать запись в unload;
3. очистить пользовательские input/textarea/select values и динамический DOM;
4. закрыть password dialogs, очистить password inputs;
5. обнулить насколько возможно временные byte arrays и отбросить ссылки на state/CryptoKey;
6. переключить UI на lock screen.

Очистка JS references не означает гарантированное стирание из RAM.

### 6.3 Межвкладочная блокировка

- Через BroadcastChannel отправлять только `LOCK`, `REVISION_CHANGED`, `VAULT_REPLACED`, `LOGOUT` плюс несекретные идентификаторы.
- Получив LOCK, каждая разблокированная вкладка самостоятельно выполняет local lock.
- Нельзя отправлять ключ, пароль, сериализованное состояние или расшифрованные поля.
- Если BroadcastChannel недоступен, вкладки должны перепроверять revision/active vault при каждом save, при visibility resume и перед повторным показом данных после background.
- Не считать BroadcastChannel механизмом аутентификации: это координация вкладок одного origin.

## 6.4 Изолированный session controller (реализован; UI не подключён)

Модуль `tools/bigo-vault-session.js` реализует локальный session lifecycle поверх crypto envelope и IndexedDB adapter:

- Controller всегда начинает в состоянии locked; `getState()`/ `save()` до unlock отклоняются.
- `createVault()` создаёт новый пустой v5 vault только если нет active record, migration marker и staging record.
- `unlock()` читает active envelope, расшифровывает его и валидирует v5 schema до выдачи состояния.
- `save()` шифрует snapshot и сохраняет через revision compare-and-swap; stale revision не перезаписывается.
- При конфликте или storage failure черновик остаётся только в памяти активной вкладки; автоматическое слияние запрещено.
- `lock()` очищает ссылки controller на state, draft и CryptoKey context; это best-effort удаление ссылок, не гарантия zeroization RAM.
- Idle timeout: 15 минут; absolute timeout: 8 часов; оба значения конфигурируемы.
- Перед lock вызывается `onLockWarning` отдельно для idle и absolute deadline (по умолчанию за 60 секунд); callback получает причину, время до lock и статус сессии. Activity продлевает idle, но не absolute timeout.
- `onLocked` получает `hadUnsavedChanges`; UI должен показать пользователю, что черновик не был сохранён, и не должен автоматически восстанавливать plaintext после lock.
- `BroadcastChannel` сообщает только `LOCK` и `REVISION_CHANGED` с несекретными идентификаторами и revision; default channel scope привязан к имени IndexedDB.
- При недоступности BroadcastChannel revision дополнительно проверяется перед save и при visibility resume; CAS остаётся источником истины.
- Async crypto/storage operation после lock не должны восстанавливать plaintext state в controller; запись до момента lock может завершиться на диске как ciphertext, но состояние не возвращается в память разблокированной сессии.

**Ограничение:** controller не подключён к текущему `bi-go-workbench.html`, не очищает DOM/form controls и не показывает lock/unlock UI. Интерфейс должен на `onLocked` очищать все пользовательские значения/DOM и предупреждать при `hadUnsavedChanges`; до этого protected mode не готов.

## 7. Backup и import

- Существующий обычный JSON export сохраняется только как явно предупреждённый plaintext export; protected mode должен выделять его как рискованный отдельный путь.
- Encrypted backup использует отдельный envelope, salt, IV и парольную фразу; никаких derived key в файле.
- Импорт сначала читает файл во временную память, проверяет size/format/allowed KDF parameters, затем decrypts и validates schema.
- Текущий active vault не меняется до подтверждения и успешной транзакции записи новой ревизии.
- Неверный пароль, изменённый ciphertext, unsupported schema или ошибка quota не меняют active vault.
- После успешного импорта другой vault должен получить новый vaultId/новую ключевую derivation или контролируемый re-encryption; старые ревизии не должны случайно приниматься как текущие.
- Recovery парольной фразы не существует. Нет master key, hidden support key или password reset.

## 8. XSS/CSP gate до protected mode

At-rest encryption уменьшает риск чтения закрытого browser profile. Оно не защищает разблокированную вкладку от same-origin script.

До выпуска:
- вынести inline JavaScript в проверяемые внешние файлы либо подготовить CSP hash/nonce стратегию;
- пересмотреть inline style атрибуты и CSP `style-src`;
- сохранить escaping для всех пользовательских/импортируемых значений; предпочитать `textContent`/DOM API там, где подходит;
- инвентаризировать все `innerHTML`, URL, style и event-handler sinks;
- расширить XSS regression tests для каждого поля диагностики, возможности, инициативы, решения, источников и импортируемых данных;
- не подключать сторонние runtime scripts без version pinning и security review;
- тестировать CSP на реальном статическом/localhost origin, не только file URL.

CSP снижает риск, но не делает XSS невозможным. Независимый threat-model/XSS review обязателен до реальных клиентских данных.

## 9. Приёмочные тесты

### Криптография и envelope
- [ ] Known-answer tests для PBKDF2 derivation и AES-GCM round-trip.
- [ ] Новый IV на каждую операцию; тест не допускает повторное использование.
- [ ] Изменение ciphertext, tag, salt, IV, AAD, vaultId, revision, KDF или schemaVersion приводит к отказу.
- [ ] Известные/неизвестные версии KDF/cipher обрабатываются fail-closed.
- [ ] Ограничение параметров до KDF защищает от завышенных итераций/DoS через повреждённый header.
- [ ] Ни пароль, ни CryptoKey, ни plaintext payload не находятся в persistent storage.

### IndexedDB и конфликты
- [ ] Две вкладки с одинаковой revision: первый writer сохраняет, второй получает conflict, обе версии не сливаются молча.
- [ ] Missed BroadcastChannel event не обходит compare-and-swap.
- [ ] Конкурентные saves одной вкладки сериализуются.
- [ ] Transaction abort/quota не повреждает предыдущую active revision.
- [ ] UI не сообщает о сохранении до transaction complete.
- [ ] Unsaved draft предупреждается и доступен для encrypted export.
- [ ] IndexedDB eviction/blocked/versionchange/close обрабатываются без автоматического сброса.

### Миграция/recovery
- [ ] Failure injection после каждого этапа staging, read-back, active switch, cleanup и marker reset.
- [ ] Гонка `discard abandoned staging` против `promote staging`: ровно одна операция должна завершиться успешно; удаление staging не может затронуть active vault.
- [ ] Mismatched raw source/in-memory state отклоняется до первой записи в IndexedDB.
- [ ] После успешной миграции отсутствуют v4/v3/v2/v1 и все recovery-prefix keys.
- [ ] Перезапуск при cleanupPending блокирует показ данных, расшифровывает encrypted cleanup manifest и повторяет очистку.
- [ ] Partial cleanup идемпотентен: уже отсутствующие ключи принимаются, неизменившиеся остатки удаляются.
- [ ] Если старая вкладка переписала legacy key после snapshot, мигратор сохраняет новую запись и оставляет conflict marker.
- [ ] Наличие recovery backup или unknown `bigo_workbench_*` key блокирует автоматическую миграцию и не удаляет эти данные.
- [ ] Старая вкладка v4, пишущая после миграции, обнаруживается как plaintext conflict.
- [ ] Потеря пароля объясняется до миграции; внешний backup проходит полный restore drill.
- [ ] Ошибка cleanup/IndexedDB недоступность не включает protected badge.

### Session lock / import / XSS
- [x] Изолированный session controller: idle/absolute timeout, background resume, явная блокировка и предварительное предупреждение.
- [ ] Подключить session controller к locked-by-default Workbench UI; скрывать/очищать DOM и формы до/после lock.
- [ ] LOCK signal блокирует вторую вкладку; сообщения не содержат секретов.
- [ ] Wrong password/tampering не меняет active vault.
- [ ] Imported hostile text не исполняется ни в одном UI sink.
- [ ] CSP включается без `unsafe-eval`; все необходимые inline сценарии устранены/хэшированы.
- [ ] Ошибка Web Crypto/secure context не приводит к plaintext fallback под видом protected mode.

## 10. План реализации по PR

1. **PR A — Storage contract / IndexedDB adapter:** versioned stores, transaction helper, revision compare-and-swap, test harness. Без включения production protected UI.
2. **PR B — Crypto envelope:** KDF/AES-GCM/AAD, fixed test vectors, fail-closed parser, encrypted backup v5. Не менять v4 storage.
3. **PR C — Protected vault UI:** create/unlock/lock, in-memory state, save pipeline, quota/error state.
4. **PR D — v4→v5 migration:** opt-in migration, staging/read-back, plaintext cleanup, crash-recovery matrix.
5. **PR E — cross-tab protocol:** revision notifications, conflict UX, lock signal, race tests.
6. **PR F — CSP/XSS hardening:** script/style refactor, CSP, comprehensive injection regressions.
7. **Release gate:** независимый security review, recovery drill, real-device UX/idle tests. Только после gate можно обсуждать использование реальных данных.

Каждый PR должен сохранять legacy v4 mode с ясным предупреждением, пока protected path не пройдёт все критерии. Не переводить всех пользователей на v5 принудительно.

## 11. Источники и обоснование

Проверены 4 декабря 2026:
- OWASP, Password Storage Cheat Sheet — Argon2id как предпочтительный KDF для общего применения; PBKDF2-HMAC-SHA-256 600 000 итераций как рекомендуемая конфигурация, когда требуется PBKDF2: https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html
- OWASP, Cryptographic Storage Cheat Sheet — выбор современных симметричных шифров и управление криптографией: https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html
- MDN, Web Crypto API — secure-context restriction и предупреждение о сложности корректной криптографической архитектуры: https://developer.mozilla.org/en-US/docs/Web/API/Web_Crypto_API
- MDN, AesGcmParams — уникальность IV при одном ключе, рекомендованный 96-bit IV и AAD: https://developer.mozilla.org/en-US/docs/Web/API/AesGcmParams
- MDN, Using IndexedDB — транзакции, same-origin, concurrency и ограничения durability/завершения при остановке браузера: https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API/Using_IndexedDB
- NIST SP 800-63B-4 — salted password-based derivation и cost factor; используется как контекст, не как утверждение о сертификации BI&GO: https://pages.nist.gov/800-63-4/sp800-63b.html

## 12. Решение и открытые вопросы

Решение для реализации v1: IndexedDB + PBKDF2-HMAC-SHA-256 + AES-256-GCM + AAD + revision compare-and-swap. Значения 600 000 PBKDF2 итераций, 15 минут idle и 8 часов absolute — стартовые параметры, требующие benchmark/UX validation.

Остаются открытыми до PR A:
- минимальные поддерживаемые браузеры и поведение запуска file/localhost/HTTPS;
- результат performance benchmark KDF на самом слабом поддерживаемом устройстве;
- решение по поведению при старой вкладке v4 во время миграции;
- дизайн encrypted draft/export при конфликте;
- выбор политики хранения/eviction и UX при потере IndexedDB.

**Статус защищённого хранилища:** crypto envelope, IndexedDB adapter, migration coordinator и session controller реализованы и тестируются изолированно. Protected Workbench UI, DOM/form clearing, CSP/XSS gate, независимый security review и recovery drill ещё не завершены. Текущий v4 alpha остаётся plaintext; эта частичная реализация не даёт ему новых гарантий.
