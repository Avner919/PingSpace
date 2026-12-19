---
last_mapped_commit: 872869cbd696de610dd511d77a19d47c34b8a76f
last_mapped_at: 2026-12-15
---
# Coding Conventions

**Analysis Date:** 2026-12-15

## Naming Patterns

**Files**

- Именуйте экранные компоненты в PascalCase, как `src/components/SparringPanel.jsx` и `src/components/PlayerOnboarding.jsx`.
- Для примитивов интерфейса используйте строчные имена, как `src/components/ui/button.jsx` и `src/components/ui/dialog.jsx`.
- Для серверных модулей используйте kebab-case и расширение `.mjs`, как в `server/runtime-store.mjs`. Тест рядом с ним называется `server/runtime-store.test.mjs`.

**Functions**

- Начинайте имя операции с глагола в camelCase, например `getPlayer`, `savePlayer`, `publishSparring` в `src/auth.mjs`.
- Для фабрик используйте префикс `create`, как в `createApi` из `server/api.mjs` и `createDeepSeekParser` из `server/deepseek.mjs`.

**Variables**

- Для констант используйте `COOKIE_NAME` в `server/api.mjs` и `DURATIONS` в `src/booking.mjs` как образцы.
- Сохраняйте границы форматов. В `src/components/SparringPanel.jsx` функция `edit` переносит `row.rating_min` в `ratingMin` и преобразует `start_at` в московское время.
- В `src/components/SparringPanel.jsx` состояние и сеттер образуют пары `thread/setThread` и `messages/setMessages`.

**Types**

- Основной код написан на JavaScript и JSX. `jsconfig.json` задаёт пути. Форму входных данных проверяйте во время исполнения по примеру `server/api.mjs`.

## Code Style

**Formatting**

- В `server/api.mjs` преобладают одинарные кавычки, отступ в два пробела и точки с запятой. В `src/components/SparringPanel.jsx` отступ короче, в `src/components/ui/button.jsx` используются двойные кавычки. Сохраняйте стиль изменяемого блока.
- В `package.json` отсутствует команда форматирования.

**Linting**

- В `package.json` отсутствуют команды lint и проверки типов. Конфигурация ESLint, Prettier или Biome в корне не обнаружена.

## Import Organization

**Order**

1. В серверном коде начинайте со стандартных модулей с префиксом `node:`, как в `server/api.mjs`.
2. В компонентах импортируйте React перед локальными примитивами, как в `src/components/SparringPanel.jsx`.
3. Подключайте функции из `src/auth.mjs` и `src/booking.mjs` именованными импортами с явным расширением. Для JSX встречается импорт `./ui/button` без расширения.

**Path Aliases**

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

---

*Convention analysis: 2026-12-15*
