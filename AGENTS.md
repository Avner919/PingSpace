<!-- >>> langwatch agent guidance begin >>> -->
<!-- Managed by 'langwatch'. Remove the marker pair to opt out. -->

LangWatch attributes this session's work and cost to the repository and branch it reports. When you start work in a different repository, branch or worktree (you cd into another checkout, run git checkout or git switch, or create a worktree), run `langwatch ingest context` from inside that directory. It prints one line, never interrupts the session, and is what attributes your work to the correct pull request.

<!-- <<< langwatch agent guidance end <<< -->

## Работа команды

Начни с [карточки оркестратора](docs/agents/orchestrator.md). Перед правками сверь назначение, версию формата и разрешённые пути. Любой новый сценарий требует отдельного решения владельца в чате до написания.

Выбери свою инструкцию — [backend](docs/agents/backend.md) или [UI](docs/agents/ui.md). Отчёт каждого исполнителя проверяет оркестратор.

Порядок ручного запуска `/goal` для конкретного красного PR — [петля /goal](docs/agents/goal-loop.md).

<!-- GSD:project-start source:PROJECT.md -->

## Project

**PingSpace**

PingSpace помогает игрокам в настольный теннис найти партнёра, договориться об игре и забронировать один или несколько столов в московском клубе. Администратор управляет расписанием. Следующая версия переводит разбор заявок на DeepSeek и вводит проверяемый процесс выпуска изменений от задачи агента до наблюдения за продакшеном.

**Core Value:** Игрок может договориться об игре и забронировать свободный стол даже при недоступности ИИ.

### Constraints

- Согласие на эту дорожную карту не означает согласия на новые тесты. Перед добавлением описать сценарий, ожидаемый результат и дождаться явного одобрения владельца. Правило распространяется на агентов и автоматизацию.
- Правки уже существующих тестов допустимы только с сохранением строгости проверок и обязательным ревью. При необходимости нового теста фоновая петля останавливается для согласования.
- Хранить ключи провайдеров на сервере. Исключить секреты и личные данные из отчётов, снимков экрана и handoff.
- Для внешних настроек и публикации подтвердить доступ и фактический результат. Отдельно проверять блокировку слияния и доступность развёрнутого приложения.

<!-- GSD:project-end -->

<!-- GSD:stack-start source:codebase/STACK.md -->

## Technology Stack

## Languages

- JavaScript в режиме ES modules согласно `package.json`. Для интерфейса используйте JSX по образцу `src/main.jsx` и `src/App.jsx`.
- Общие расчёты времени и бронирования размещены в `src/booking.mjs`. Этот модуль импортирует и сервер в `server/postgres-store.mjs`. Сохраняйте его независимость от DOM.
- CSS и Tailwind в `src/index.css`, HTML в `index.html`.
- SQL для PostgreSQL в `supabase/migrations/` и `server/postgres-store.mjs`, SQL для SQLite в `server/store.mjs`.

## Runtime

- Целевая версия Node.js 24.x указана в `package.json`. В оболочке проверки установлена 26.13.1. Для воспроизводимой сборки используйте 24.x.
- Сервер использует встроенные `node:http` в `server/start.mjs`, `node:sqlite` и `node:crypto` в `server/store.mjs`, `node:util.parseEnv` в `server/runtime-store.mjs`.
- npm 11.20.0 в локальной оболочке. Версия npm в `package.json` не закреплена.
- Для установки выполните `npm ci`. Версии библиотек ниже взяты из `package-lock.json`.

## Frameworks

- React и React DOM 19.3.1. В `src/main.jsx` корень создаётся через `createRoot`, в `src/App.jsx` состояние хранится в хуках.
- HTTP API реализован функцией `createApi` в `server/api.mjs`. Внедряйте хранилища при создании обработчика.
- `npm test` запускает встроенный раннер Node для `src/booking.test.mjs` и `server/*.test.mjs` согласно `package.json`.
- `@playwright/test` 1.65.1 запускает `tests/e2e/` через `npm run test:ui`. В `playwright.config.mjs` заданы мобильный и настольный размеры окна и канал Chrome.
- Для браузерных тестов используйте отдельный сервер `tests/vite.config.mjs` без облачных хранилищ. Проверки внешних сервисов вынесены в `scripts/check-postgres.mjs`, `scripts/check-deepseek-live.mjs`, `scripts/check-sparring-live.mjs` и `scripts/check-sparring-browser-live.mjs`.
- Vite 6.4.6, `@vitejs/plugin-react` 4.7.0 и `@tailwindcss/vite` 4.3.5 подключены в `vite.config.js`. Tailwind CSS 4.3.5 обрабатывает `src/index.css`.
- Команды `npm run dev` и `npm run preview` подключают API через один плагин в `vite.config.js`. Обе команды инициализируют PostgreSQL.

## Key Dependencies

- Radix UI 1.8.1 предоставляет Dialog и Slot в `src/components/ui/dialog.jsx` и `src/components/ui/button.jsx`. Варианты кнопки задаёт class-variance-authority 0.7.1.
- Для объединения классов используйте `cn` из `src/lib/utils.js`, где подключены clsx 2.1.1 и tailwind-merge 3.7.0. Иконки в `src/App.jsx` предоставляет lucide-react 0.468.0.
- `@neondatabase/serverless` 1.2.1 и ws 8.23.0 обеспечивают подключение к Neon в `server/postgres-store.mjs`. В `package-lock.json` также есть pg 8.23.1. Рабочий Pool импортируется из пакета Neon.
- Для Supabase и DeepSeek используйте встроенный fetch с подменяемым `fetchImpl` по образцу `server/players-store.mjs`, `server/sparring-store.mjs` и `server/deepseek.mjs`.

## Configuration

- Перед запуском API задайте `DATABASE_URL` для `server/runtime-store.mjs`. Параметры дополнительных сервисов перечислены в `.planning/codebase/INTEGRATIONS.md`.
- В `server/start.mjs` адрес и порт задают `HOST` и `PORT`. По умолчанию сервер слушает `127.0.0.1:5173`.
- В `vite.config.js` псевдоним `@` указывает на `src/`. Согласуйте его с `tests/vite.config.mjs` при изменении путей.
- `npm run build` создаёт `dist/`. Параметры публикации задаёт `vercel.json`.

## Platform Requirements

- Для обычной разработки нужны Node.js, npm и доступ к Neon через `server/runtime-store.mjs`. Для UI-тестов нужен браузер, выбранный через `PLAYWRIGHT_CHANNEL` в `playwright.config.mjs`.
- Vercel раздаёт `dist/` и вызывает `api/index.mjs` согласно `vercel.json`.
- Для самостоятельного запуска после сборки выполните `npm start`. Обработчик `server/start.mjs` обслуживает файлы и API в одном процессе.

<!-- GSD:stack-end -->

<!-- GSD:conventions-start source:CONVENTIONS.md -->

## Conventions

## Naming Patterns

- Именуйте экранные компоненты в PascalCase, как `src/components/SparringPanel.jsx` и `src/components/PlayerOnboarding.jsx`.
- Для примитивов интерфейса используйте строчные имена, как `src/components/ui/button.jsx` и `src/components/ui/dialog.jsx`.
- Для серверных модулей используйте kebab-case и расширение `.mjs`, как в `server/runtime-store.mjs`. Тест рядом с ним называется `server/runtime-store.test.mjs`.
- Начинайте имя операции с глагола в camelCase, например `getPlayer`, `savePlayer`, `publishSparring` в `src/auth.mjs`.
- Для фабрик используйте префикс `create`, как в `createApi` из `server/api.mjs` и `createDeepSeekParser` из `server/deepseek.mjs`.
- Для констант используйте `COOKIE_NAME` в `server/api.mjs` и `DURATIONS` в `src/booking.mjs` как образцы.
- Сохраняйте границы форматов. В `src/components/SparringPanel.jsx` функция `edit` переносит `row.rating_min` в `ratingMin` и преобразует `start_at` в московское время.
- В `src/components/SparringPanel.jsx` состояние и сеттер образуют пары `thread/setThread` и `messages/setMessages`.
- Основной код написан на JavaScript и JSX. `jsconfig.json` задаёт пути. Форму входных данных проверяйте во время исполнения по примеру `server/api.mjs`.

## Code Style

- В `server/api.mjs` преобладают одинарные кавычки, отступ в два пробела и точки с запятой. В `src/components/SparringPanel.jsx` отступ короче, в `src/components/ui/button.jsx` используются двойные кавычки. Сохраняйте стиль изменяемого блока.
- В `package.json` отсутствует команда форматирования.
- В `package.json` отсутствуют команды lint и проверки типов. Конфигурация ESLint, Prettier или Biome в корне не обнаружена.

## Import Organization

- `jsconfig.json` и `tests/vite.config.mjs` сопоставляют `@` с `src`. Пример использования `@/lib/utils` находится в `src/components/ui/button.jsx`.
- В `server/api.mjs` используйте относительные пути с расширением `.mjs` для запуска в Node.

## Error Handling

- В `server/api.mjs` проверяйте заголовки и тело через `body(req)`. Ожидаемые ошибки оформляйте как `ApiError` с HTTP-статусом и русским сообщением.
- В `src/auth.mjs` проводите запросы через `request`. Клиент различает ошибку соединения, некорректный ответ и ошибку HTTP с полем `error`.
- В `src/components/SparringPanel.jsx` оборачивайте изменения в `perform`. Блок `finally` снимает блокировку повторной отправки. Очищайте форму только после успеха.

## Logging

- `server/start.mjs` выводит адрес через `console.log` и ошибки запуска через `console.error`.
- В `server/api.mjs` общий обработчик пишет сообщение неожиданной ошибки с префиксом PingSpace API. Ожидаемые `ApiError` пропускают эту ветку.

## Comments

- Поясняйте границы проверок, как в `server/deepseek.test.mjs`, или причину изоляции окружения, как в `tests/vite.config.mjs`.
- Регулярное применение JSDoc или TSDoc в `server/api.mjs` и `src/components/SparringPanel.jsx` не обнаружено.

## Function Design

- **Size.** Выделяйте отдельную функцию для каждой операции. В `src/auth.mjs` обёртки определяют маршрут и аргументы, общий транспорт сосредоточен в `request`.
- **Parameters.** Передавайте зависимости объектом опций. `createApi` в `server/api.mjs` принимает часы `now`, хранилища и параметры DeepSeek.
- **Return Values.** В `src/components/SparringPanel.jsx` функция `perform` возвращает данные при успехе и `null` при ошибке или занятом обработчике.
- Для периодических запросов в `src/components/SparringPanel.jsx` сверяйте версию ответа и выбранный диалог. При очистке эффекта остановите таймер и увеличьте версию.

## Module Design

- Экспортируйте экранный компонент по умолчанию, как `src/components/SparringPanel.jsx`. Для клиентских операций используйте именованные экспорты из `src/auth.mjs`.
- Подключайте модули напрямую, как в `server/api.mjs`. Промежуточные файлы реэкспорта в `src/components/` не обнаружены.
- В `src/components/ui/button.jsx` задавайте варианты через `cva` и объединяйте классы с помощью `cn` из `src/lib/utils.js`.

<!-- GSD:conventions-end -->

<!-- GSD:architecture-start source:ARCHITECTURE.md -->

## Architecture

## System Overview

```text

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

## Layers

- **Интерфейс.** `src/App.jsx` и `src/components/` управляют состоянием через хуки. Для каждой операции используйте именованный метод `src/auth.mjs`.
- **Транспорт.** `server/api.mjs` разбирает cookie, HTTP-метод, путь и JSON, выбирает операцию и формирует ответ.
- **Предметная логика.** `server/sparring.mjs` связывает профиль, репозиторий и парсер черновиков. Бронирования используют функции `src/booking.mjs` внутри хранилища.
- **Данные.** `server/postgres-store.mjs` управляет транзакциями. `server/players-store.mjs` и `server/sparring-store.mjs` обращаются к Supabase через подменяемый `fetchImpl`.

## Data Flow

### Primary Request Path

### Sparring and Chat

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

### Divergent dependency wiring

## Error Handling

- `server/api.mjs` возвращает JSON с полем `error`. Для исключений без статуса используется 500 и общее сообщение.
- `api/index.mjs` сбрасывает `ready` при исключении и отвечает 503, позволяя следующему запросу повторить инициализацию.
- `src/auth.mjs` различает сетевой сбой и ошибку чтения JSON. `src/App.jsx` выводит сообщение и восстанавливает состояние после ошибки записи.

## Cross-Cutting Concerns

- **Журналирование.** `server/api.mjs` пишет неожиданные исключения в `console.error`.
- **Валидация.** Сохраняйте серверные проверки в `server/players-store.mjs`, `server/sparring.mjs` и `server/postgres-store.mjs` независимо от ограничений формы.
- **Сессии.** `server/api.mjs` устанавливает cookie `pingspace_session` с HttpOnly и SameSite=Lax. Secure зависит от HTTPS, Vercel и публичного адреса.

<!-- GSD:architecture-end -->

<!-- GSD:skills-start source:skills/ -->

## Project Skills

No project skills found. Add skills to any of: `.claude/skills/`, `.agents/skills/`, `.cursor/skills/`, `.github/skills/`, or `.codex/skills/` with a `SKILL.md` index file.
<!-- GSD:skills-end -->

<!-- GSD:workflow-start source:GSD defaults -->

## GSD Workflow Enforcement

Before using Edit, Write, or other file-changing tools, start work through a GSD command so planning artifacts and execution context stay in sync.

Use these entry points:
- `$gsd-fast` for a trivial task inline, with no subagents and no PLAN.md
- `$gsd-quick` for small fixes, doc updates, and ad-hoc tasks
- `$gsd-debug` for investigation and bug fixing
- `$gsd-execute-phase` for planned phase work

Do not make direct repo edits outside a GSD workflow unless the user explicitly asks to bypass it.
<!-- GSD:workflow-end -->

<!-- GSD:profile-start -->

## Developer Profile

> Profile not yet configured. Run `$gsd-profile-user` to generate your developer profile.
> This section is managed by `generate-claude-profile` -- do not edit manually.
<!-- GSD:profile-end -->
