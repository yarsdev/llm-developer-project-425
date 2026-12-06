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
- 2 секрета в Lockbox (ydb-endpoint, ydb-database)
- Сервисный аккаунт ai-studio-sa создан с ролями functions.functionInvoker, serverless.mcpGateways.invoker, lockbox.payloadViewer, ai.languageModels.user, ydb.editor.

```bash
git clone https://github.com/yarsdev/llm-developer-project-425.git
cd llm-developer-project-425
```

## Использование
Start up clould function
```
yc serverless function version create \
  --function-name email-poller \
  --runtime nodejs22 \
  --entrypoint email_poller.handle \
  --memory 256m \
  --execution-timeout 120s \
  --source-path email_poller.js \
  --service-account-id <SA_ID> \
  --environment YC_FOLDER_ID=<folder-id>,IMAP_HOST=imap.yandex.ru,IMAP_USER=helpdesk@yandex.ru,SMTP_HOST=smtp.yandex.ru,SMTP_PORT=465,SMTP_USER=helpdesk@yandex.ru,HELPDESK_MAILBOX=helpdesk@yandex.ru \
  --secret environment-variable=IMAP_PASSWORD,name=email-credentials,key=password \
  --secret environment-variable=SMTP_PASSWORD,name=email-credentials,key=password
```

---

<details>
<summary>Автоматические тесты Хекслета</summary>

Тесты запускаются на каждый коммит. За запуск отвечает файл `.github/workflows/hexlet-check.yml` — не удаляйте и не переименовывайте ни его, ни репозиторий.

</details>

## О Хекслете

[Хекслет](https://ru.hexlet.io/) — школа программирования: авторские программы обучения с практикой, поддержкой наставников и реальными проектами, которые остаются в резюме. Этот репозиторий — один из таких проектов.
