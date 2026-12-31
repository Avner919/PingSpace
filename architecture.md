# Архитектура PingSpace

Документ описывает [PingSpace v1.0](https://github.com/Avner919/PingSpace/tree/v1.0), выпущенный 30 декабря 2026 года. DeepSeek помогает заполнить черновик заявки. Сервер подбирает партнёров по совпадению времени начала и длительности игры с учётом рейтинга. Подбор по частичному пересечению интервалов и лимит в пять заявок пока не реализованы. См. [описание спаррингов](sparring-implementation.md).

## Компоненты

```mermaid
flowchart TB
    Browser["Браузер: React + Vite + Tailwind + shadcn/ui"]
    Local["Локальный Node.js API\nVite dev / preview или npm start"]
    Cloud["Vercel Function\napi/index.mjs"]
    Logic["Общий API: аккаунты, бронирование, профили, спарринги\nserver/api.mjs"]
    Neon[("Neon Postgres\nusers, sessions, bookings")]
    Dashboard["Supabase Dashboard\nуправление игроками"]
    Supabase[("Supabase Postgres\nplayers, sparring_requests,\nsparring_conversations, sparring_messages")]
    Browser -->|"/api/* локально"| Local
    Browser -->|"/api/* на опубликованном сайте"| Cloud
    Local --> Logic
    Cloud --> Logic
    Logic -->|"server/postgres-store.mjs"| Neon
    Dashboard --> Supabase
    Logic -->|"server/players-store.mjs + sparring-store.mjs"| Supabase
    Logic -->|"server/deepseek.mjs: текст и рейтинг"| DeepSeek["DeepSeek API: черновик условий"]
    Supabase -. "players.account_id → users.id\nлогическая связь между базами" .-> Neon
```

- Клиент отвечает за выбор столов, даты, времени и отображение состояния. Сервер проверяет авторизацию, доступность, цену и отмену.
- В production Vercel раздаёт `dist`, а `/api/*` направляет в `api/index.mjs`. Локально API подключается к Vite либо к серверу `server/start.mjs`.
- **Neon** хранит аккаунты, сессии и брони. При одинаковом `DATABASE_URL` локальная и опубликованная версии используют общие данные.
- **Supabase** хранит профили, заявки на спарринг, диалоги и сообщения. Сервер обращается к REST API с secret/service key, проверяя Neon-сессию и права на каждую операцию. Клиент не обращается к таблицам напрямую.
- **DeepSeek** разбирает пожелания в черновик формы. Публикация требует подтверждения игрока; подбор и объяснения выполняются сервером без LLM. При отказе DeepSeek доступен ручной ввод.
- Supabase Auth не используется: вход в PingSpace обслуживает существующая система аккаунтов в Neon.

## Схема Neon Postgres

Фактическое определение таблиц находится в `server/postgres-store.mjs`. При инициализации сервер выполняет `CREATE TABLE IF NOT EXISTS` и создаёт индексы.

```mermaid
erDiagram
    users ||--o{ sessions : "user_id"
    users ||--o{ bookings : "user_id"

    users {
        text id PK "UUID, сохранённый как TEXT"
        text email UK "NOT NULL"
        text role "player или admin; NOT NULL"
        text salt "NOT NULL"
        text password_hash "scrypt; NOT NULL"
        text created_at "ISO 8601; NOT NULL"
    }
    sessions {
        text token_hash PK "SHA-256 токена"
        text user_id FK "NOT NULL; ON DELETE CASCADE"
        bigint expires_at "Unix timestamp в миллисекундах; NOT NULL"
    }
    bookings {
        text id PK "UUID, сохранённый как TEXT"
        text user_id FK "NOT NULL"
        jsonb data "Полная групповая бронь; NOT NULL"
    }
```

Все столбцы этих трёх таблиц обязательны. `users.email` уникален; `users.role` ограничен значениями `player` и `admin`. Индексы `sessions_user` и `bookings_user` созданы по `user_id`. Удаление User каскадно удаляет его Session, но не Booking: внешний ключ брони блокирует удаление владельца с существующими бронями.

### Содержимое bookings.data

Это JSONB-документ внутри строки `bookings`, а не отдельные SQL-столбцы.

| Поле | Содержимое |
| --- | --- |
| `id`, `userId` | ID брони и владельца; дублируют идентификаторы строки |
| `locationId` | `moscow` |
| `tables` | Массив номеров выбранных столов, от одного до трёх |
| `date`, `start`, `duration` | Московская дата `YYYY-MM-DD`, начало в минутах от полуночи, длительность в минутах |
| `startAt`, `endAt` | Абсолютные моменты времени, ISO 8601 UTC |
| `pricePerTable`, `price` | Цена за стол и итог в рублях, зафиксированные при создании |
| `status` | `active` или `cancelled` |
| `createdAt` | Момент создания, ISO 8601 UTC |
| `cancelledAt`, `cancelledBy`, `cancelledByRole` | Добавляются при отмене: время, ID и роль отменившего |

Локация и столы задаются в `src/booking.mjs`: Москва, Тверская, 11, три стола, `Europe/Moscow`. Отдельных физических таблиц `locations`, `tables` и `booking_tables` сейчас нет.

### Согласованность бронирования

- Длительность 30–240 минут с шагом 30 минут; можно бронировать 1–3 стола на один интервал. Работа круглосуточная.
- Тариф за стол: первый час 800 ₽, последующее время 500 ₽/час; неполные часы рассчитываются пропорционально. Итог умножается на число столов.
- Создание и отмена выполняются в транзакции Postgres с `pg_advisory_xact_lock(918734)`. Проверка занятости и запись группы сериализованы между экземплярами приложения, использующими этот код.
- Проверка пересечений выполняется прикладным кодом, а не SQL exclusion constraint. Прямая запись в таблицу вне API не получает этих проверок.
- Владелец или администратор может отменить всю группу не позднее чем за 60 минут до начала. Запись сохраняется в истории.

## Схема Supabase Postgres

Проект: [PingSpace](https://supabase.com/dashboard/project/zappwcmotscranlpqjrp). Таблица `public.players` создана 21 ноября 2026 года через SQL Editor. Версионируемый SQL хранится в `supabase/migrations/20261121090000_create_players.sql`; запись в историю Supabase CLI migrations не добавлялась.

```mermaid
erDiagram
    players {
        uuid id PK "DEFAULT gen_random_uuid()"
        uuid account_id UK "NULL; логическая связь с Neon users.id"
        text nickname "NOT NULL; уникален по lower(nickname)"
        text full_name "NOT NULL"
        smallint rating "NULL или 0..1500"
        smallint birth_year "NULL или допустимый год рождения"
        timestamptz last_visit_at "NULL или подтверждённое посещение"
        timestamptz consent_given_at "NULL для старых профилей"
        text consent_version "players-v1 для согласия через сайт"
        timestamptz created_at "NOT NULL; DEFAULT now()"
        timestamptz updated_at "NOT NULL; DEFAULT now()"
    }
```

| Поле | Правило |
| --- | --- |
| `id` | Уникальный идентификатор игрока, создаётся автоматически |
| `account_id` | Необязательный ID аккаунта Neon. Уникален среди непустых значений |
| `nickname` | 2–32 символа, без пробелов по краям; уникальный индекс `players_nickname_unique` по `lower(nickname)` |
| `full_name` | 1–150 символов, без пробелов по краям |
| `rating` | Целое 0–1500 включительно; NULL означает, что рейтинг не определён |
| `birth_year` | SQL CHECK: 1900–2100; trigger дополнительно запрещает год позже текущего года базы |
| `last_visit_at` | Подтверждённый визит в клуб; trigger запрещает будущее время. NULL — посещение неизвестно |
| `consent_given_at`, `consent_version` | Момент и версия добровольного согласия; сервер записывает `players-v1`, старые профили могут не иметь этих значений |
| `created_at` | Trigger задаёт дату создания и сохраняет её при обновлении |
| `updated_at` | Trigger устанавливает `now()` при создании и каждом обновлении |

Trigger `players_validate_and_timestamp` вызывает функцию `public.validate_player_record()` перед INSERT и UPDATE. Функция использует пустой `search_path` и не объявлена `SECURITY DEFINER`.

### Связь профиля с аккаунтом

Player можно завести до регистрации пользователя: `account_id` допускает NULL. У аккаунта может быть не более одного связанного профиля; аккаунт администратора не обязан иметь профиль игрока.

`players.account_id` имеет тип UUID, а `users.id` в Neon — TEXT с UUID-значением. **Это логическая связь между разными базами, не внешний ключ.** Supabase не проверяет наличие аккаунта в Neon и не выполняет каскадных изменений. При создании профиля сервер берёт ID только из текущей проверенной сессии, проверяет согласие и не привязывает существующий несвязанный профиль по имени или никнейму. Повторный запрос для того же аккаунта возвращает существующий профиль. Синхронизации удаления и общей транзакции между базами нет.

Вход на сайт и создание брони не подтверждают фактическое посещение клуба. Они не обновляют `last_visit_at`; для этого в будущем нужен отдельный процесс подтверждения визита.

## Заявки и переписка в Supabase

Миграция `supabase/migrations/20261123114630_add_sparring_requests_and_chat.sql` применена к облачному проекту 23 ноября 2026. Дополнительные поля согласия профиля применены ранее миграцией `add_player_profile_consent`; SQL для сверки находится в `PROFILE-REGISTRATION.md`. Начальный SQL `players` сам по себе не содержит полей согласия: при развёртывании новой базы нужно учитывать этот отдельный шаг. Повторно применять CREATE TABLE к текущей базе не нужно.

```mermaid
erDiagram
    players ||--o{ sparring_requests : player_id
    players ||--o{ sparring_conversations : player_a
    players ||--o{ sparring_conversations : player_b
    sparring_requests o|--o{ sparring_conversations : request_id
    sparring_conversations ||--o{ sparring_messages : conversation_id
    players ||--o{ sparring_messages : sender_id
    sparring_requests {
        uuid id PK
        uuid player_id FK
        timestamptz start_at
        timestamptz end_at
        smallint duration
        smallint rating_min "nullable"
        smallint rating_max "nullable"
        text comment "до 280 символов"
        text status "active или closed"
        timestamptz created_at
        timestamptz updated_at
    }
    sparring_conversations {
        uuid id PK
        uuid player_a FK
        uuid player_b FK
        uuid request_id FK "nullable"
        timestamptz created_at
        timestamptz updated_at
    }
    sparring_messages {
        uuid id PK
        uuid conversation_id FK
        uuid sender_id FK
        text body "1..2000 символов после trim"
        timestamptz created_at
    }
```

- В заявке `end_at = start_at + duration`, длительность 30–240 минут с шагом 30; начало кратно 30 минутам. Границы рейтинга необязательны, 0–1500 и min ≤ max. Уникальный частичный индекс запрещает одинаковые активные `(player_id, start_at, duration)`.
- Текущий сервис выбирает только будущие активные заявки с одинаковыми началом и длительностью, проверяет диапазоны рейтинга с обеих сторон, сортирует по разнице рейтинга/времени/никнейму и выдаёт до 10 разных игроков. Количественного предела заявок пока нет. Пересечение времени и максимум 5 — следующие требования, не действующие ограничения БД.
- Диалог уникален по упорядоченной паре `(player_a, player_b)`, с CHECK `player_a < player_b`. Внешние ключи на игроков каскадные; удаление исходной заявки устанавливает `request_id = NULL`, не удаляя переписку.
- Сообщения удаляются вместе с диалогом. Trigger проверяет, что отправитель входит в пару, задаёт время сообщения и обновляет `updated_at` диалога. Trigger заявки сохраняет `created_at` и обновляет `updated_at`.
- Индексы: активные заявки по времени, диалоги по второму участнику/обновлению, сообщения по диалогу и дате/ID. RLS включён на всех трёх таблицах; CRUD предоставлен только `service_role`, права `PUBLIC`, `anon`, `authenticated` отозваны. Trigger-функции используют пустой search_path и не объявлены SECURITY DEFINER.
- Сервер разрешает открыть диалог только с текущей рекомендацией, проверяет владельца при изменении заявки и участника при чтении/отправке сообщения. Существующий чат сохраняется после закрытия заявки. Повторное/конкурентное закрытие идемпотентно: возвращает закрытую запись, права владельца проверяются при каждом запросе. API возвращает последние 100 сообщений; клиент опрашивает чат каждые 4 секунды, общее состояние каждые 15 секунд.
- Черновики чата хранятся в React-состоянии по ID диалога и не переносятся между собеседниками. Завершение отправки очищает только соответствующий черновик; запоздалые ответы проверяются по ID выбранного диалога и версии запроса. Черновики не сохраняются после закрытия панели/перезагрузки.
- Полное имя, e-mail, год рождения и `account_id` отсутствуют в карточках рекомендаций. Сообщения отображаются как текст. Блокировки, жалобы, уведомления и более старая история пока не реализованы.

## HTTP API профилей и спаррингов

Все перечисленные маршруты требуют Neon-сессии. POST проверяет origin, JSON, `X-PingSpace-Client: 1` и совпадение `expectedUserId` с пользователем сессии. Создание профиля дополнительно требует согласие, а создание/изменение заявки — согласие на публикацию.

| Метод | Путь | Назначение |
| --- | --- | --- |
| GET / POST | `/api/player` | Получить свой профиль / добровольно создать |
| GET | `/api/sparring` | Свои заявки, рекомендации и диалоги |
| POST | `/api/sparring/requests` | Создать заявку |
| POST | `/api/sparring/requests/:id` | Изменить свою будущую активную заявку |
| POST | `/api/sparring/requests/:id/close` | Закрыть свою заявку |
| POST | `/api/sparring/draft` | Разобрать текст через DeepSeek, без записи заявки |
| POST | `/api/sparring/conversations` | Открыть или вернуть диалог по `requestId` |
| GET / POST | `/api/sparring/conversations/:id/messages` | Прочитать / отправить сообщения своего диалога |

Браузер передаёт `{text, expectedUserId}` с заголовком `X-PingSpace-Client`. После проверки сессии, автора и профиля сервер вызывает `POST https://api.deepseek.com/chat/completions` с авторизацией Bearer, `stream: false`, `thinking.type: disabled` и `response_format.type: json_object`. Сервер требует `finish_reason: stop` и непустую строку JSON в `choices[0].message.content`. Некорректный ответ даёт 502, отсутствие ключа, таймаут или отказ провайдера — 503. Сервер проверяет пять полей, отбрасывает лишние и сам формирует вопросы. Публикация выполняется отдельно через `POST /api/sparring/requests` с согласием игрока. Частота AI-запросов ограничена в памяти отдельного экземпляра API; общего распределённого лимита пока нет. Секреты и внутренняя ошибка провайдера не возвращаются клиенту. При HTTP-ошибке DeepSeek сервер пишет только HTTP-статус и разрешённый код провайдера, без тела ответа/промпта/ключа. Подбор не проверяет свободные столы и не вызывает API бронирования.

## Доступ и секреты

- Neon доступен серверу через `DATABASE_URL`. Пароли хранятся как scrypt-хеши с солью; браузер получает случайный токен в HttpOnly-cookie `pingspace_session`, сервер хранит SHA-256 токена. Сессия действует 30 дней.
- Сервер выдаёт игроку только его брони; администратору доступны все брони и список аккаунтов. Публичная занятость не содержит персональных данных владельца.
- На `public.players` включён RLS. У `PUBLIC`, `anon` и `authenticated` отозваны права на таблицу; разрешающих публичных политик нет. `service_role` имеет SELECT, INSERT, UPDATE, DELETE. Управление через Dashboard выполняется с административными правами.
- `SUPABASE_URL` и `SUPABASE_SECRET_KEY` (либо `SUPABASE_SERVICE_ROLE_KEY`) читаются сервером из окружения, `.env.local` или `.env.vercel.local`. Ключ не попадает в браузер; Neon-сессия не является Supabase JWT. Таблицы спаррингов также имеют RLS и закрыты для публичных ролей; авторизация выполняется общим API.
- `DEEPSEEK_API_KEY` и необязательный `DEEPSEEK_MODEL` читаются аналогично. Модель по умолчанию `deepseek-flash`; ключ передаётся провайдеру заголовком, не в URL. Таймаут 15 секунд. Текст и рейтинг передаются DeepSeek; e-mail, полное имя, список кандидатов и сообщения чата не передаются.
- Локальный сервер выбирает URL Neon по приоритету: окружение `DATABASE_URL` → `.env.local` → `.env.vercel.local`. При отсутствии настройки или ошибке соединения автоматического переключения на SQLite нет.
- SQLite-реализация сохранена для существующих тестов и переноса старых данных. Рабочие `dev`, `preview`, `start` и `admin` используют Neon.

## Основные файлы

| Файл | Ответственность |
| --- | --- |
| `src/App.jsx`, `src/auth.mjs` | Интерфейс и HTTP-клиент |
| `src/booking.mjs` | Доменная модель, тариф, время и доступность |
| `server/api.mjs` | Авторизация запросов, cookie, HTTP API |
| `server/postgres-store.mjs` | Таблицы Neon и операции с данными |
| `server/runtime-store.mjs` | Выбор локального подключения к Neon |
| `server/players-store.mjs` | Профили, согласие и Supabase REST |
| `server/sparring.mjs`, `server/sparring-store.mjs` | Правила подбора, права и хранение заявок/чата |
| `server/deepseek.mjs` | Разбор текста и валидация AI-черновика |
| `src/components/PlayerOnboarding.jsx`, `src/components/SparringPanel.jsx` | Формы профиля, заявок, рекомендаций и чата |
| `server/sparring-api.test.mjs`, `scripts/check-sparring-live.mjs` | Автотесты и реальная интеграционная проверка |
| `playwright.config.mjs`, `tests/e2e/sparring-chat.spec.mjs`, `tests/vite.config.mjs` | Браузерные регрессии чата; изолированный frontend без облачного API |
| `vite.config.js`, `server/start.mjs` | Локальный сервер |
| `api/index.mjs`, `vercel.json` | Развёртывание API и фронтенда в Vercel |
| `supabase/migrations/20261121090000_create_players.sql` | Таблица игроков, ограничения, trigger и права |
| `supabase/migrations/20261123114630_add_sparring_requests_and_chat.sql` | Таблицы заявок/чата, индексы, triggers и права |
| `supabase/README.md` | Правила заполнения базы игроков |

## Проверенный релиз v1.0 от 30 декабря 2026 года

[Открыть PingSpace](https://pingspace-tau.vercel.app/) · [Коммит `623aec1`](https://github.com/Avner919/PingSpace/commit/623aec11002bde11709836a38bdbfa3b3babf635) · [Выпуск на Vercel через GitHub Actions](https://github.com/Avner919/PingSpace/actions/runs/52809562787)

Перед слиянием [PR №17](https://github.com/Avner919/PingSpace/pull/17) локально прошли 98 тестов Node.js, 12 проверок Playwright с подменами API и сборка. Оба задания [CI](https://github.com/Avner919/PingSpace/actions/runs/52809268965) прошли с первой попытки. Содержимое коммита слияния совпало с проверенным кандидатом.

После выпуска главная страница и [`/api/health`](https://pingspace-tau.vercel.app/api/health) вернули HTTP 200. Проверка подтвердила доступность Neon и Supabase, а также совпадение SHA с тегом `v1.0`. Она не вызывает DeepSeek. UptimeRobot проверяет `/api/health` каждые пять минут.
