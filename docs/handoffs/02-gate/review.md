# 02-03 · Обязательные проверки main

base 46d660ed40d8956c4511bd98b7d3c8428046aaa5

## Назначение

Оркестратор ведёт проверку защиты main. Формат v1 фиксирует SHA, PR, ссылку на отзыв, запуск, оба статуса и решение GitHub о возможности слияния. Доказательства остаются в этой карточке и 02-VALIDATION.md ветки координации. Рабочие копии backend и UI в демонстрации не участвуют.

Только в отдельной ветке демонстрации разрешены временный шаг после тестов Playwright в .github/workflows/pr.yml и нейтральное отличие docs/ci.md. Во второй ревизии восстановить workflow полностью. Новых тестов нет. Демонстрацию закрыть без слияния.

## Сверка перед изменением

[Правило main](https://github.com/Avner919/PingSpace/settings/rules/29719247) активно. Подтверждён административный доступ. [Node.js](https://github.com/Avner919/PingSpace/actions/runs/49880703004/job/153715200938) и [Playwright](https://github.com/Avner919/PingSpace/actions/runs/49880703004/job/153715201372) на 459c268 завершились успешно. Оба статуса выставляет github-actions, ID 15368.

## Результат изменения

16 декабря 2026, 22:19 МСК. Получено разрешение владельца на изменение правила. Снимок перед PUT хранится локально в .artifacts/phase02-03/ruleset-29719247-before.json. Повторные GET правила и [действующих ограничений](https://api.github.com/repos/Avner919/PingSpace/rules/branches/main) подтвердили оба обязательных контекста от приложения 15368. Требование обновления ветки отключено. Область только main, исключений и обходов нет. Параметры ревью совпадают с исходными, включая одно одобрение, сброс устаревших отзывов, возможность одобрения владельцем после push и только merge commit.

Демонстрацию публиковать после отдельного решения. На каждой ревизии требуется личное одобрение владельца.

Локально подготовлены 9458a53eb3ea4332887c5f8399fe09e421c42ace и a2d6b6a93628f17c55a6fc5fa548ca3e78a211cf. Обе версии прошли actionlint и git diff --check. У первой изменены только docs/ci.md и три строки шага Playwright. У второй workflow идентичен main. Приложение и тесты не изменены.

02-03-2 · [PR №3](https://github.com/Avner919/PingSpace/pull/3), ревизия 9458a53eb3ea4332887c5f8399fe09e421c42ace. После [одобрения](https://github.com/Avner919/PingSpace/pull/3#pullrequestreview-6378621386) GitHub GraphQL вернул APPROVED, MERGEABLE без конфликтов и mergeStateStatus BLOCKED. Оба контекста isRequired=true. Только Playwright дал FAILURE. [Запуск при открытии](https://github.com/Avner919/PingSpace/actions/runs/49883485602) и [после снятия Draft](https://github.com/Avner919/PingSpace/actions/runs/49883533244) завершились без отмены. Node.js и тесты UI успешны. Упал временный шаг, диагностика отметила post-test step. В обоих архивах проверен единственный report.txt. Попытки слияния не было.

02-03-3 · [PR №3](https://github.com/Avner919/PingSpace/pull/3), ревизия a2d6b6a93628f17c55a6fc5fa548ca3e78a211cf. Изменение сбросило первое одобрение (DISMISSED). После [второго одобрения](https://github.com/Avner919/PingSpace/pull/3#pullrequestreview-6378679519) оба [обязательных статуса](https://github.com/Avner919/PingSpace/actions/runs/49884399755) успешны. Владелец подтвердил доступность слияния в интерфейсе. GitHub GraphQL вернул APPROVED, MERGEABLE, CLEAN. PR закрыт без слияния, REST подтвердил closed и merged=false. Удалённая main осталась на 46d660ed40d8956c4511bd98b7d3c8428046aaa5.
