---
last_mapped_commit: 872869cbd696de610dd511d77a19d47c34b8a76f
last_mapped_at: 2026-12-15
---
# Testing Patterns

**Analysis Date:** 2026-12-15

## Test Framework

**Runner**

- `package.json` указывает Node 24.x. Основная команда вызывает встроенный `node:test` с явными путями.
- `package.json` фиксирует `@playwright/test` 1.65.1. Настройки браузера находятся в `playwright.config.mjs`.

**Assertion Library**

- Для Node импортируйте `node:assert/strict` по примеру `src/booking.test.mjs`. Для браузера используйте `expect` из `@playwright/test`, как в `tests/e2e/sparring-ai.spec.mjs`.

**Run Commands**

Команды из корня проекта по `package.json` и варианты запуска отдельных файлов в PowerShell.

```powershell
npm.cmd test
node --test server/sparring-api.test.mjs
node --test --watch src/booking.test.mjs
npm.cmd run test:ui
npm.cmd run test:ui -- --project=mobile tests/e2e/sparring-chat.spec.mjs
```

В `playwright.config.mjs` выбран канал Chrome с переопределением через `PLAYWRIGHT_CHANNEL`. Освободите порт 5181. Playwright запускает собственный Vite с `reuseExistingServer:false` и таймаутом 30 секунд.

## Test File Organization

**Location and Naming**

- В `package.json` команда `npm test` включает только `src/booking.test.mjs` и `server/*.test.mjs`. Добавляя второй тест в `src/` или вложенную серверную папку, обновите список запуска.
- Браузерные файлы `*.spec.mjs` находятся в `tests/e2e/`. Их запускает отдельная команда `test:ui`.

**Structure**

```text
src/booking.test.mjs
server/api.test.mjs
server/deepseek.test.mjs
server/players-store.test.mjs
server/runtime-store.test.mjs
server/sparring-api.test.mjs
tests/e2e/sparring-ai.spec.mjs
tests/e2e/sparring-chat.spec.mjs
tests/fixtures/sparring-ai-cases.json
tests/vite.config.mjs
```

## Test Structure

**Suite Organization**

В `src/booking.test.mjs` используйте самостоятельные тесты с английским описанием проверяемого поведения.

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { priceFor } from './booking.mjs';

test('all eight durations use the confirmed stepped and prorated tariff', () => {
  assert.deepEqual([30,60,90,120,150,180,210,240].map(d => priceFor(d)), [400,800,1050,1300,1550,1800,2050,2300]);
  for (const d of [0,45,270,60.5]) assert.throws(() => priceFor(d));
});
```

- В `server/api.test.mjs` вызывайте `host(t, options)` для изолированного API с фиксированными часами и SQLite в памяти.
- Слушатель в `server/api.test.mjs` получает свободный порт на `127.0.0.1`. Через `t.after(close)` закрываются HTTP-сервер и API.
- Создавайте отдельный `browser(base)` на сеанс. В `server/api.test.mjs` этот помощник сохраняет cookie и добавляет заголовки для POST.

## Mocking

- В `server/deepseek.test.mjs` фабрика получает замену `fetchImpl`. Сохраняйте структуру ответа поставщика, чтобы проверить разбор и нормализацию.

```js
fetchImpl: async () => Response.json({
  choices: [{finish_reason: 'stop', message: {content: JSON.stringify(raw)}}]
})
```

- В `tests/e2e/sparring-ai.spec.mjs` перехватывайте `**/api/**` через `page.route` до `page.goto('/')`. Возвращайте `route.fulfill` для известных маршрутов и выбрасывайте ошибку при неожиданном запросе.
- В `tests/vite.config.mjs` запускается только клиент. Сохраняйте изоляцию от облачных баз.
- В `server/api.test.mjs` оставляйте реальную HTTP-обработку, а в `server/deepseek.test.mjs` проверяйте сам парсер. Подмена сети проверяет обработку структурированных данных. Качество понимания русского текста оценивает отдельная проверка `scripts/check-deepseek-live.mjs`.

## Fixtures and Factories

В `src/booking.test.mjs` задавайте время явно и меняйте отдельные параметры через объект опций.

```js
const now = new Date('2030-01-01T09:00:00Z');
const base = { date: '2030-01-02', table: 1, start: 600, duration: 60, now };
const booked = (options = {}) => makeBooking({ ...base, actor: alice, bookings: [], ...options });
```

- В `src/booking.test.mjs` функция `memory()` создаёт отдельный `Map` с методами хранилища браузера.
- В `server/deepseek.test.mjs` каждый пример из `tests/fixtures/sparring-ai-cases.json` создаёт тест по `example.id`. Сравнивайте весь `draft` и число вопросов по незаполненным полям даты, начала и длительности.

## Coverage

Порог покрытия и отдельная команда в `package.json` не обнаружены. Для локального отчёта используйте встроенный режим Node с теми же путями.

```powershell
node --test --experimental-test-coverage src/booking.test.mjs server/*.test.mjs
```

## Test Types

- **Unit Tests.** В `src/booking.test.mjs` проверяются тарифы и московские даты. В `server/deepseek.test.mjs` проверяются ограничения времени, длительности и рейтинга.
- **Integration Tests.** В `server/sparring-api.test.mjs` проверяются владение заявкой, согласие, рекомендации, приватность диалогов и конкурентное закрытие.
- **E2E Tests.** По `playwright.config.mjs` проекты desktop (1365 × 1000) и mobile (375 × 812) запускаются параллельно в headless-режиме. Трассировки сбоев сохраняются в `.artifacts/playwright-results/`.
- **External Checks.** В `package.json` отдельно определены `test:postgres`, `test:sparring:live`, `test:deepseek:live` и `test:sparring:browser`. Они не входят в `npm test`. Перед запуском проверяйте целевое окружение в соответствующем скрипте из `scripts/`.

## Common Patterns

**Async Testing**

Для доступных элементов используйте роли и подписи, как в `tests/e2e/sparring-ai.spec.mjs`.

```js
await page.getByRole('button',{name:'Найти партнёра',exact:true}).click();
await expect(page.getByLabel('Пожелания AI-помощнику')).toBeVisible();
```

В `tests/e2e/sparring-chat.spec.mjs` проверяйте сохранность черновика при смене партнёра, задержке ответа и сбое отправки.

**Error Testing**

В `server/deepseek.test.mjs` проверяйте статус ошибки для каждого некорректного варианта.

```js
await assert.rejects(() => parser({...valid,...patch})('Условия игры',null),
  error => error.status === 502);
```

В `tests/e2e/sparring-ai.spec.mjs` дополнительно проверяйте, что при ответе 503 пользователь может заполнить форму вручную.

---

*Testing analysis: 2026-12-15*
