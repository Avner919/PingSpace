---
last_mapped_commit: 872869cbd696de610dd511d77a19d47c34b8a76f
last_mapped_at: 2026-12-15
---
# External Integrations

**Analysis Date:** 2026-12-15

## APIs & External Services

**DeepSeek**
- `server/deepseek.mjs` отправляет текст, рейтинг и московскую дату и время по POST на `https://api.deepseek.com/chat/completions`. Ключ передаётся только в заголовке Authorization Bearer. Перенаправления запрещены. Таймаут в 15 секунд включает чтение ответа.
- Сервер читает `DEEPSEEK_API_KEY` и необязательную `DEEPSEEK_MODEL` при разборе. По умолчанию используется `deepseek-flash` без потока и режима рассуждений, с JSON-ответом и лимитом 600 токенов.
- При `finish_reason=stop` парсер проверяет пять полей в `choices[0].message.content` и формирует вопросы локально. Некорректный ответ даёт 502, отсутствие ключа или отказ сервиса даёт 503. Ручная заявка доступна в обоих случаях. Публикация требует отдельного согласия.

**Supabase REST**
- `server/players-store.mjs` обращается к `/rest/v1/players` с таймаутом 8 секунд. `server/sparring-store.mjs` обращается к таблицам заявок и чата через `/rest/v1/` с таймаутом 10 секунд.
- Оба клиента отправляют серверный ключ в `apikey` и добавляют Bearer для JWT. Они преобразуют нарушение уникальности PostgreSQL в конфликт 409, сбой связи в 503. В браузере используйте `src/auth.mjs` для запросов к собственному API.
- `src/components/SparringPanel.jsx` обновляет список каждые 15 секунд и сообщения открытой переписки каждые 4 секунды.

## Data Storage

**Databases**
- Neon PostgreSQL хранит `users`, `sessions` и `bookings`. В `server/postgres-store.mjs` пул Neon ограничен тремя подключениями на экземпляр. Для транзакций используется `pg_advisory_xact_lock`. Бронирования содержат данные JSONB.
- Основная схема создаётся в `server/postgres-store.mjs`. Скрипт переноса данных `scripts/migrate-to-postgres.mjs` использует тот же идентификатор блокировки.
- Профили Supabase создаёт миграция `supabase/migrations/20261121090000_create_players.sql`. Заявки, переписки и сообщения создаёт `supabase/migrations/20261123114630_add_sparring_requests_and_chat.sql`. Обе включают RLS и предоставляют доступ роли `service_role`.
- Без переданного хранилища `server/api.mjs` создаёт SQLite через `server/store.mjs`. Обычные точки входа `vite.config.js`, `server/start.mjs` и `api/index.mjs` явно передают PostgreSQL. Отсутствие подключения к Neon не переключает их на SQLite.

**File Storage**
- Локальная база по умолчанию использует `.data/pingspace.sqlite` с переопределением каталога через `PINGSPACE_DATA_DIR` в `server/api.mjs`. Подключение объектного хранилища не обнаружено.

**Caching**
- `src/auth.mjs` и `server/api.mjs` отключают HTTP-кеширование ответов. `api/index.mjs` повторно использует обещание инициализации в пределах экземпляра и сбрасывает его при ошибке.
- Счётчики ограничений в `server/api.mjs` хранятся в локальном Map. Общий кеш между экземплярами не обнаружен.

## Authentication & Identity

**Auth Provider**
- Собственная авторизация в `server/store.mjs` и `server/postgres-store.mjs` использует scrypt с солью и хеши токенов сессий. Администратора создаёт `server/admin.mjs` через `npm run admin`.
- `server/api.mjs` проверяет Origin и выдаёт cookie `pingspace_session` на 30 дней с HttpOnly и SameSite=Lax. Secure включается при TLS, на Vercel или при публичном HTTPS-адресе. `src/auth.mjs` использует same-origin.

## Monitoring & Observability

**Error Tracking**
- Внешняя система сбора ошибок в `package.json` и `api/index.mjs` не обнаружена.

**Logs**
- `api/index.mjs` и `server/postgres-store.mjs` пишут ошибки подключения в console.error. `server/api.mjs` журналирует неожиданные исключения. `server/deepseek.mjs` выводит HTTP-статус и статус провайдера через console.warn.

## CI/CD & Deployment

**Hosting**
- `vercel.json` задаёт команду `npm run build`, каталог `dist/`, перенаправление `/api/:path*` на `/api/index` и лимит 30 секунд для `api/index.mjs`.

**CI Pipeline**
- Отдельный конвейер CI в репозитории не обнаружен. `package.json` содержит независимые команды проверок, в `vercel.json` указана только сборка.

## Environment Configuration

**Required env vars**
- `DATABASE_URL` обязателен для рабочего API. На Vercel `api/index.mjs` вызывает `server/postgres-store.mjs` с настройками процесса. Для локального запуска `server/runtime-store.mjs` читает только параметр подключения.
- Для профилей и спаррингов `server/players-store.mjs` ожидает `SUPABASE_URL` и `SUPABASE_SECRET_KEY` либо резервный `SUPABASE_SERVICE_ROLE_KEY`. Без них операции профиля и спаррингов недоступны, бронирования работают независимо.
- Для черновиков нужен `DEEPSEEK_API_KEY` в `server/deepseek.mjs`. Для явного адреса приложения используйте `PINGSPACE_PUBLIC_ORIGIN` в `server/api.mjs`.

**Secrets location**
- Настройки читаются из окружения процесса. При локальном поиске `server/runtime-store.mjs`, `server/players-store.mjs` и `server/deepseek.mjs` проверяют `.env.local`, затем `.env.vercel.local`. Храните ключи на сервере.

## Webhooks & Callbacks

**Incoming**
- Входящие вебхуки в маршрутах `server/api.mjs` не обнаружены.

**Outgoing**
- Исходящие вебхуки не обнаружены. `server/deepseek.mjs`, `server/players-store.mjs` и `server/sparring-store.mjs` ожидают ответы внешних API в рамках запроса.

---

*Integration audit: 2026-12-15*
