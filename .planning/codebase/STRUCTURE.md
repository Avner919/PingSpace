---
last_mapped_commit: 872869cbd696de610dd511d77a19d47c34b8a76f
last_mapped_at: 2026-12-15
---
# Codebase Structure

**Analysis Date:** 2026-12-15

## Directory Layout

```
PingSpace/
├── api/                 # Обработчик Vercel
├── product/             # Описание продукта и модели данных
│   └── data-shape/
├── public/              # Статические ресурсы
├── scripts/             # Миграция и проверки внешних систем
├── server/              # HTTP API, сервисы, хранилища и тесты
├── src/                 # React и общие правила календаря
│   ├── components/      # Предметные панели и формы
│   │   └── ui/          # Базовые компоненты
│   └── lib/             # Вспомогательные функции UI
├── supabase/
│   └── migrations/      # SQL для профилей и спаррингов
├── tests/
│   ├── e2e/             # Сценарии Playwright
│   └── fixtures/        # Данные сценариев
├── index.html           # HTML приложения
├── package.json         # Команды и зависимости
├── vite.config.js       # Сборка и локальный API
└── vercel.json          # Маршрутизация размещённого приложения
```

## Directory Purposes

- `src/` объединяет оболочку `src/App.jsx`, стили `src/index.css`, клиент API `src/auth.mjs` и общую логику `src/booking.mjs`.
- `src/components/` содержит `src/components/PlayerOnboarding.jsx` и `src/components/SparringPanel.jsx`. Элементы общего назначения лежат уровнем ниже в `src/components/ui/`.
- `server/` содержит фабрику `server/api.mjs`, автономный запуск `server/start.mjs` и адаптеры данных. В `api/index.mjs` находится только точка входа Vercel с инициализацией зависимостей.
- `supabase/README.md` сопровождает `supabase/migrations/20261121090000_create_players.sql` и `supabase/migrations/20261123114630_add_sparring_requests_and_chat.sql`.
- `scripts/migrate-to-postgres.mjs` и `scripts/check-postgres.mjs` относятся к основной базе. Для проверок подключённых сервисов выделены `scripts/check-deepseek-live.mjs`, `scripts/check-sparring-live.mjs` и `scripts/check-sparring-browser-live.mjs`.
- `product/product-overview.md`, `product/product-roadmap.md` и `product/data-shape/data-shape.md` описывают продукт. Технические материалы в корне включают `architecture.md`, `PROFILE-REGISTRATION.md` и `sparring-implementation.md`.

## Key File Locations

**Entry Points**

- `index.html` → `src/main.jsx` → `src/App.jsx` для браузера.
- `vite.config.js` и `server/start.mjs` подключают `server/runtime-store.mjs`.
- `vercel.json` направляет запросы в `api/index.mjs`.

**Configuration**

- `package.json` и `package-lock.json` определяют команды и зависимости.
- `vite.config.js` подключает React, Tailwind и псевдоним `@` для `src/`. Сверяйте настройки путей с `jsconfig.json` и `tests/vite.config.mjs`.
- `components.json` содержит конфигурацию компонентов. `playwright.config.mjs` задаёт параметры браузерных тестов.

**Core Logic**

- `src/booking.mjs` содержит функции календаря и операций с бронями. Проверяйте оба адаптера в `server/store.mjs` и `server/postgres-store.mjs`.
- `server/players-store.mjs` отвечает за профили. `server/sparring.mjs` связывает их с заявками и разговорами через `server/sparring-store.mjs`.
- `server/deepseek.mjs` реализует разбор текста черновика.

**Testing**

- `src/booking.test.mjs` и `server/players-store.test.mjs` соседствуют с реализациями.
- `server/api.test.mjs` и `server/sparring-api.test.mjs` проверяют HTTP-сценарии.
- `tests/vite.config.mjs` запускает только интерфейс. Не подключайте к нему плагин рабочего API из `vite.config.js`.
- `tests/e2e/sparring-ai.spec.mjs` и `tests/e2e/sparring-chat.spec.mjs` содержат браузерные сценарии.

## Naming Conventions

**Files**

- Используйте PascalCase для предметных компонентов по образцу `src/components/SparringPanel.jsx` и нижний регистр для примитивов по образцу `src/components/ui/button.jsx`.
- Для модулей Node.js используйте строчные имена с дефисами и расширение `.mjs`, как в `server/runtime-store.mjs`.
- Добавляйте `.test.mjs` к имени модуля для локальных тестов и `.spec.mjs` для сценариев в `tests/e2e/`.

**Directories**

- Используйте короткие строчные имена вроде `src/lib/` и `tests/fixtures/`. Пример составного имени — `product/data-shape/`.

## Where to Add New Code

**New Feature**

1. Создайте панель в `src/components/` и подключите её из `src/App.jsx`. Вызовы HTTP оформите функциями в `src/auth.mjs`.
2. Добавьте маршрут в `server/api.mjs` и вынесите предметные проверки в модуль по образцу `server/sparring.mjs`.
3. При добавлении зависимости обновите `vite.config.js`, `server/start.mjs` и `api/index.mjs`.
4. Поместите тест сервиса рядом с модулем в `server/`, браузерный сценарий в `tests/e2e/` и набор примеров в `tests/fixtures/` по образцу `tests/fixtures/sparring-ai-cases.json`.

**New Component/Module**

- Общие элементы интерфейса размещайте в `src/components/ui/` рядом с `src/components/ui/dialog.jsx`.
- Для изменения схемы Supabase добавьте SQL с временной меткой и описанием через подчёркивания в `supabase/migrations/`. Для основной базы проверьте `server/postgres-store.mjs` и `scripts/migrate-to-postgres.mjs`.

**Utilities**

- Для утилит оформления используйте `src/lib/utils.js`. Общие правила времени и длительности размещайте в `src/booking.mjs`, который импортирует также `server/sparring.mjs`.

## Special Directories

| Directory | Purpose | Generated | Committed |
|-----------|---------|-----------|-----------|
| `dist/` | Результат сборки для `server/start.mjs` и Vercel | Да | Git отслеживает в том числе `dist/index.html` |
| `node_modules/` | Установленные зависимости | Да | Git отслеживает в том числе `node_modules/.package-lock.json` |

Вносите изменения в `src/`, `public/` и `package.json`. Для проверки результата сборки используйте `dist/`.

---

*Structure analysis: 2026-12-15*
