---
last_mapped_commit: 872869cbd696de610dd511d77a19d47c34b8a76f
last_mapped_at: 2026-12-15
---
# Technology Stack

**Analysis Date:** 2026-12-15

## Languages

**Primary**
- JavaScript в режиме ES modules согласно `package.json`. Для интерфейса используйте JSX по образцу `src/main.jsx` и `src/App.jsx`.
- Общие расчёты времени и бронирования размещены в `src/booking.mjs`. Этот модуль импортирует и сервер в `server/postgres-store.mjs`. Сохраняйте его независимость от DOM.

**Secondary**
- CSS и Tailwind в `src/index.css`, HTML в `index.html`.
- SQL для PostgreSQL в `supabase/migrations/` и `server/postgres-store.mjs`, SQL для SQLite в `server/store.mjs`.

## Runtime

**Environment**
- Целевая версия Node.js 24.x указана в `package.json`. В оболочке проверки установлена 26.13.1. Для воспроизводимой сборки используйте 24.x.
- Сервер использует встроенные `node:http` в `server/start.mjs`, `node:sqlite` и `node:crypto` в `server/store.mjs`, `node:util.parseEnv` в `server/runtime-store.mjs`.

**Package Manager**
- npm 11.20.0 в локальной оболочке. Версия npm в `package.json` не закреплена.
- Для установки выполните `npm ci`. Версии библиотек ниже взяты из `package-lock.json`.

## Frameworks

**Core**
- React и React DOM 19.3.1. В `src/main.jsx` корень создаётся через `createRoot`, в `src/App.jsx` состояние хранится в хуках.
- HTTP API реализован функцией `createApi` в `server/api.mjs`. Внедряйте хранилища при создании обработчика.

**Testing**
- `npm test` запускает встроенный раннер Node для `src/booking.test.mjs` и `server/*.test.mjs` согласно `package.json`.
- `@playwright/test` 1.65.1 запускает `tests/e2e/` через `npm run test:ui`. В `playwright.config.mjs` заданы мобильный и настольный размеры окна и канал Chrome.
- Для браузерных тестов используйте отдельный сервер `tests/vite.config.mjs` без облачных хранилищ. Проверки внешних сервисов вынесены в `scripts/check-postgres.mjs`, `scripts/check-deepseek-live.mjs`, `scripts/check-sparring-live.mjs` и `scripts/check-sparring-browser-live.mjs`.

**Build/Dev**
- Vite 6.4.6, `@vitejs/plugin-react` 4.7.0 и `@tailwindcss/vite` 4.3.5 подключены в `vite.config.js`. Tailwind CSS 4.3.5 обрабатывает `src/index.css`.
- Команды `npm run dev` и `npm run preview` подключают API через один плагин в `vite.config.js`. Обе команды инициализируют PostgreSQL.

## Key Dependencies

**Critical**
- Radix UI 1.8.1 предоставляет Dialog и Slot в `src/components/ui/dialog.jsx` и `src/components/ui/button.jsx`. Варианты кнопки задаёт class-variance-authority 0.7.1.
- Для объединения классов используйте `cn` из `src/lib/utils.js`, где подключены clsx 2.1.1 и tailwind-merge 3.7.0. Иконки в `src/App.jsx` предоставляет lucide-react 0.468.0.

**Infrastructure**
- `@neondatabase/serverless` 1.2.1 и ws 8.23.0 обеспечивают подключение к Neon в `server/postgres-store.mjs`. В `package-lock.json` также есть pg 8.23.1. Рабочий Pool импортируется из пакета Neon.
- Для Supabase и DeepSeek используйте встроенный fetch с подменяемым `fetchImpl` по образцу `server/players-store.mjs`, `server/sparring-store.mjs` и `server/deepseek.mjs`.

## Configuration

**Environment**
- Перед запуском API задайте `DATABASE_URL` для `server/runtime-store.mjs`. Параметры дополнительных сервисов перечислены в `.planning/codebase/INTEGRATIONS.md`.
- В `server/start.mjs` адрес и порт задают `HOST` и `PORT`. По умолчанию сервер слушает `127.0.0.1:5173`.

**Build**
- В `vite.config.js` псевдоним `@` указывает на `src/`. Согласуйте его с `tests/vite.config.mjs` при изменении путей.
- `npm run build` создаёт `dist/`. Параметры публикации задаёт `vercel.json`.

## Platform Requirements

**Development**
- Для обычной разработки нужны Node.js, npm и доступ к Neon через `server/runtime-store.mjs`. Для UI-тестов нужен браузер, выбранный через `PLAYWRIGHT_CHANNEL` в `playwright.config.mjs`.

**Production**
- Vercel раздаёт `dist/` и вызывает `api/index.mjs` согласно `vercel.json`.
- Для самостоятельного запуска после сборки выполните `npm start`. Обработчик `server/start.mjs` обслуживает файлы и API в одном процессе.

---

*Stack analysis: 2026-12-15*
