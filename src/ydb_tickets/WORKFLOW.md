## Deploy workflow
```
yc serverless workflow create \
  --name daily-escalation \
  --yaml-spec src/workflow.yaml \
  --service-account-id ajeumqfanc3ntif81l6t
```

## Update workflow
yc serverless workflow update --name daily-escalation --yaml-spec src/workflow.yaml

## Workflow cron
```
yc serverless workflow update \
  --name daily-escalation \
  --yaml-spec src/workflow.yaml \
  --schedule-cron-expression "0 9 * * ? *" \
  --schedule-timezone Europe/Moscow
```