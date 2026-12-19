---
last_mapped_commit: 872869cbd696de610dd511d77a19d47c34b8a76f
last_mapped_at: 2026-12-15
---
<!-- refreshed: 2026-12-15 -->

# Architecture

**Analysis Date:** 2026-12-15

## System Overview

```text
React SPA
src/main.jsx → src/App.jsx → src/components/
                   ↓ HTTP через src/auth.mjs
vite.config.js | server/start.mjs | api/index.mjs
                   ↓
              server/api.mjs
             /       |         \
  учётные записи   игроки       спарринги → server/deepseek.mjs
  бронирования       |             |
       ↓             ↓             ↓
   PostgreSQL       Supabase REST API
```

## Component Responsibilities

| Component | Responsibility | File |
|-----------|----------------|------|
| App | Сессия, выбор слотов, диалоги и синхронизация | `src/App.jsx` |
| PlayerOnboarding | Ввод профиля | `src/components/PlayerOnboarding.jsx` |
| SparringPanel | Заявки, черновик и переписка | `src/components/SparringPanel.jsx` |
| HTTP | Запросы клиента и маршрутизация сервера | `src/auth.mjs`, `server/api.mjs` |
| Booking | Расписание, цены и правила операций | `src/booking.mjs` |
| Store | Аккаунты, сессии и брони | `server/postgres-store.mjs`, `server/store.mjs` |
| Players | Проверка полей и доступ к профилям | `server/players-store.mjs` |
| Sparring | Проверки доступа, правила и хранение заявок | `server/sparring.mjs`, `server/sparring-store.mjs` |

## Pattern Overview

React SPA обращается к единому HTTP API на Node.js. Фабрика `createApi` в `server/api.mjs` принимает зависимости при запуске.
Правила календаря в `src/booking.mjs` импортируют обе стороны. Сохраняйте этот модуль независимым от DOM и серверных драйверов.

## Layers

- **Интерфейс.** `src/App.jsx` и `src/components/` управляют состоянием через хуки. Для каждой операции используйте именованный метод `src/auth.mjs`.
- **Транспорт.** `server/api.mjs` разбирает cookie, HTTP-метод, путь и JSON, выбирает операцию и формирует ответ.
- **Предметная логика.** `server/sparring.mjs` связывает профиль, репозиторий и парсер черновиков. Бронирования используют функции `src/booking.mjs` внутри хранилища.
- **Данные.** `server/postgres-store.mjs` управляет транзакциями. `server/players-store.mjs` и `server/sparring-store.mjs` обращаются к Supabase через подменяемый `fetchImpl`.

## Data Flow

### Primary Request Path

1. `src/App.jsx:131` передаёт дату, столы, начало, длительность и `expectedUserId` в `createBooking`.
2. `src/auth.mjs:16` отправляет POST на `/api/bookings`.
3. `server/api.mjs:79` сверяет переданный идентификатор с текущим пользователем и вызывает `store.book`.
4. `server/postgres-store.mjs:28` проверяет календарь, получает брони внутри транзакции, вызывает `makeBooking` и записывает результат.
5. `server/api.mjs:82` возвращает 201 со снимком состояния и созданной бронью. При сбое `src/App.jsx:133` запрашивает состояние повторно.

### Sparring and Chat

1. `src/components/SparringPanel.jsx` запрашивает список и отдельно сообщения выбранного диалога через `src/auth.mjs`.
2. `server/api.mjs:56` направляет запрос черновика в `sparring.draft` с отдельным ограничением частоты. Парсер создаётся в `server/deepseek.mjs`.
3. Публикация проходит через отдельный маршрут `server/api.mjs:57`. `server/sparring.mjs` проверяет профиль, согласие, время, длительность и рейтинг.
4. `server/api.mjs:60` передаёт открытие разговора в сервис. Доступ к данным сосредоточен в `server/sparring-store.mjs`.

**State Management**

- `src/App.jsx:87` обновляет состояние раз в 15 секунд. `syncRef` позволяет игнорировать устаревшие ответы.
- `src/components/SparringPanel.jsx:18` обновляет панель раз в 15 секунд и сообщения раз в 4 секунды. При смене диалога сохраняйте очистку таймера и проверку версии запроса.

## Key Abstractions

- `createApi` в `server/api.mjs` возвращает `handle`, `close` и `store`. В тестах можно передать часы и хранилища.
- `createSparringService` в `server/sparring.mjs` принимает `repo`, `players`, `now` и `parseDraft`. Проверяйте бизнес-правила здесь до вызова репозитория.
- `ApiError` в `server/store.mjs` задаёт HTTP-статус и сообщение для клиента.

## Entry Points

- `index.html` загружает `src/main.jsx`, где React монтирует `App` в `#root` с `StrictMode`.
- `vite.config.js` подключает API в dev и preview, при закрытии вызывает `api.close()`.
- `server/start.mjs` обслуживает `dist/` и API через `node:http`.
- `vercel.json` направляет `/api/:path*` в `api/index.mjs`. Обработчик повторно использует обещание инициализации в пределах экземпляра.

## Architectural Constraints

- **Конкурентность.** Асинхронные запросы пересекаются. `server/postgres-store.mjs:14` сериализует операции через общий `pg_advisory_xact_lock` до конца транзакции.
- **Состояние процесса.** Карта лимитов в `server/api.mjs` принадлежит экземпляру API. У разных экземпляров `api/index.mjs` независимые счётчики.
- **Циклы импортов.** В рассмотренных цепочках `server/api.mjs` и `src/App.jsx` не обнаружены.
- **Границы транзакций.** Запросы `server/players-store.mjs` и `server/sparring-store.mjs` выполняются отдельно от транзакции `server/postgres-store.mjs`.

## Anti-Patterns

### Implicit store selection

Без `store` фабрика `server/api.mjs` создаёт SQLite через `server/store.mjs`. Такой тест не проверяет блокировки PostgreSQL. Для рабочего запуска следуйте `server/runtime-store.mjs` или `api/index.mjs`.

### Divergent dependency wiring

`vite.config.js`, `server/start.mjs` и `api/index.mjs` отдельно собирают зависимости. Изменение одной точки может оставить функцию недоступной в другой. При изменении сигнатуры `createApi` сверяйте все три вызова.

## Error Handling

- `server/api.mjs` возвращает JSON с полем `error`. Для исключений без статуса используется 500 и общее сообщение.
- `api/index.mjs` сбрасывает `ready` при исключении и отвечает 503, позволяя следующему запросу повторить инициализацию.
- `src/auth.mjs` различает сетевой сбой и ошибку чтения JSON. `src/App.jsx` выводит сообщение и восстанавливает состояние после ошибки записи.

## Cross-Cutting Concerns

- **Журналирование.** `server/api.mjs` пишет неожиданные исключения в `console.error`.
- **Валидация.** Сохраняйте серверные проверки в `server/players-store.mjs`, `server/sparring.mjs` и `server/postgres-store.mjs` независимо от ограничений формы.
- **Сессии.** `server/api.mjs` устанавливает cookie `pingspace_session` с HttpOnly и SameSite=Lax. Secure зависит от HTTPS, Vercel и публичного адреса.

---

*Architecture analysis: 2026-12-15*
