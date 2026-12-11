# AI-агент службы поддержки


[![hexlet-check](https://github.com/yarsdev/llm-developer-project-425/actions/workflows/hexlet-check.yml/badge.svg)](https://github.com/yarsdev/llm-developer-project-425/actions)

Соберите Help Desk-агента на Yandex AI Studio: почтовый агент (IMAP/SMTP) принимает
обращения сотрудников, ищет ответ в корпоративной базе знаний (RAG) и при необходимости
заводит тикет и сохраняет переписку в YDB Serverless. По пути освоите агента в AI Studio
(Responses API), собственный MCP-инструмент, workflow по расписанию, RAG, защиту от
prompt injection и PII-утечек, а также наблюдаемость (трейсы и токены). Решение
разворачивается в вашем аккаунте Yandex Cloud (Cloud Functions, Workflows, MCP Hub,
Lockbox). Сдача — репозиторий с конфигами и рабочий почтовый агент.

Учебный проект Хекслета: https://ru.hexlet.io/programs/llm-developer
Как это должно работать: 

## Стек

- Разное

## Установка
- 3 секрета в Lockbox (ydb-endpoint, ydb-database, email-credentials — SMTP-пароль)
- Сервисный аккаунт ai-studio-sa создан с ролями functions.functionInvoker, serverless.mcpGateways.invoker, lockbox.payloadViewer, ai.languageModels.user, ydb.editor.

```bash
git clone https://github.com/yarsdev/llm-developer-project-425.git
cd llm-developer-project-425
```

## Использование
Получение токена
`export YDB_TOKEN="$(yc iam create-token)"`

Собрать бандлы функций
```
npm ci
npm run build
```

Задеплоить email-poller лямбду на облако
```
yc serverless function version create \
  --function-name email-poller \
  --runtime nodejs22 \
  --entrypoint email_poller.handle \
  --memory 256m \
  --execution-timeout 120s \
  --source-path dist/email_poller.js \
  --service-account-id ajembh986q7uon6i3hj9 \
  --environment YC_FOLDER_ID=b1gsvvgg9q7go1q1mj2q,IMAP_HOST=imap.yandex.ru,IMAP_USER=maximov.user@yandex.ru,SMTP_HOST=smtp.yandex.ru,SMTP_PORT=465,SMTP_USER=maximov.user@yandex.ru,HELPDESK_MAILBOX=maximov.user@yandex.ru,AI_STUDIO_SEARCH_INDEX_ID=fvtt9b92s405kdgaqir0,AI_STUDIO_FILE_SEARCH_MAX_RESULTS=3 \
  --secret environment-variable=IMAP_PASSWORD,name=email-credentials,key=password \
  --secret environment-variable=YDB_ENDPOINT,name=ydb-endpoint,key=value \
  --secret environment-variable=YDB_DATABASE,name=ydb-database,key=value \
  --secret environment-variable=SMTP_PASSWORD,name=email-credentials,key=password
```

> `AI_STUDIO_SEARCH_INDEX_ID` — ID поискового индекса (Vector Store) для `file_search`.
> Без него инструмент не подключается. Несколько индексов можно передать через запятую.
> `AI_STUDIO_FILE_SEARCH_MAX_RESULTS` — сколько фрагментов возвращать (по умолчанию `3`).

Создать для email-poller Cron
```
yc serverless trigger create timer \
  --name email-poller-trigger \
  --cron-expression "0/1 * * * ? *" \
  --invoke-function-name email-poller \
  --invoke-function-tag '$latest' \
  --invoke-function-service-account-id ajembh986q7uon6i3hj9
```

Задеплоить лямбду для ydb-tickets
```
yc serverless function version create \
  --function-name ydb-tickets \
  --runtime nodejs22 \
  --entrypoint ydb_tickets.handle \
  --memory 256m \
  --execution-timeout 30s \
  --source-path dist/ydb_tickets.js \
  --service-account-id ajembh986q7uon6i3hj9 \
  --secret environment-variable=YDB_ENDPOINT,name=ydb-endpoint,key=value \
  --secret environment-variable=YDB_DATABASE,name=ydb-database,key=value
```

> `YDB_TOKEN` в Cloud Functions не нужен: функция берёт IAM-токен сервисного аккаунта
> из metadata-сервиса (у SA должна быть роль `ydb.editor`). Для локального запуска
> задайте `YDB_TOKEN="$(yc iam create-token)"`.

Задеплоить email-sender лямбду на облако
```
yc serverless function version create \
  --function-name email-sender \
  --runtime nodejs22 \
  --entrypoint email_sender.handle \
  --memory 256m \
  --execution-timeout 120s \
  --source-path dist/email_sender.js \
  --service-account-id ajembh986q7uon6i3hj9 \
  --environment OPERATOR_EMAIL=operator@example.com,SMTP_HOST=smtp.yandex.ru,SMTP_PORT=465,SMTP_USER=maximov.user@yandex.ru,SMTP_FROM=maximov.user@yandex.ru \
  --secret environment-variable=SMTP_PASSWORD,name=email-credentials,key=password
```

> Получатель письма берётся только из `OPERATOR_EMAIL`; поле `to` в теле запроса
> игнорируется. `SMTP_FROM` необязателен — по умолчанию совпадает с `SMTP_USER`.

Создать MCP Hub gateway через CLI
```
yc serverless mcp-gateway create \
  --name ydb-tickets-mcp \
  --service-account-id ajembh986q7uon6i3hj9 \
  --tools-file ./src/ydb_tickets/mcp-tools.yaml
```

Проверить AI Studio (MCP + поиск по базе знаний)
```
YC_IAM_TOKEN="$(yc iam create-token)" \
YC_FOLDER_ID=b1gsvvgg9q7go1q1mj2q \
AI_STUDIO_SEARCH_INDEX_ID=fvtt9b92s405kdgaqir0 \
AI_STUDIO_FILE_SEARCH_MAX_RESULTS=3 \
npm run smoke:ai-studio
```

> Smoke-тест проверяет вызов MCP-инструмента, а при заданном
> `AI_STUDIO_SEARCH_INDEX_ID` — ещё и `file_search_call` в ответе.

Задеплоить workflow ежедневной эскалации
```
yc serverless workflow create \
  --name daily-escalation \
  --yaml-spec src/workflow.yaml \
  --service-account-id ajeumqfanc3ntif81l6t
```

Обновить workflow и включить расписание
```
yc serverless workflow update \
  --name daily-escalation \
  --yaml-spec src/workflow.yaml \
  --schedule-cron-expression "0 9 * * ? *" \
  --schedule-timezone Europe/Moscow
```

---

<details>
<summary>Автоматические тесты Хекслета</summary>

Тесты запускаются на каждый коммит. За запуск отвечает файл `.github/workflows/hexlet-check.yml` — не удаляйте и не переименовывайте ни его, ни репозиторий.

</details>

## О Хекслете

[Хекслет](https://ru.hexlet.io/) — школа программирования: авторские программы обучения с практикой, поддержкой наставников и реальными проектами, которые остаются в резюме. Этот репозиторий — один из таких проектов.
