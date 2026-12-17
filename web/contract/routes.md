# Webchat do Ciel

`GET /chats` lista as conversas e a pasta inicial. `POST /chats` recebe `{}`
ou `{cwd}`. Para `GET /history`, `/pending`, `/models`, `/functions` e
`/events`, passe `?chat=<uuid>`. Já os POSTs recebem JSON com `chatId` e:

| Rota | Campos adicionais |
| --- | --- |
| `/chat` | `text` (resposta SSE, começa em `ready`) |
| `/approve` | `id`, `decision` (`allow` ou `deny`) |
| `/abort` | nenhum |
| `/mode` | `mode` (`analise`, `plan` ou `build`) |
| `/model` | `provider`, `modelId` |

`GET /events?chat=<uuid>&live=1` começa com um snapshot e segue com
eventos sem nome. O painel mantém até 1.000 eventos por conversa em memória;
o histórico oficial continua no JSONL da sessão. Os exemplos em `fixtures/`
são capturas de referência do ciel-omp para replay no cliente.

| Evento | Autor conectado | JSONL de referência / snapshot | Observador ao vivo |
|---|---|---|---|
| `ready` | sim | não | não |
| `text_delta`, `thinking_delta` | sim | não | não |
| `assistant_text`, `usage` | sim | sim | não |
| Demais eventos normalizados | sim | sim | sim |

`/functions` informa `name`, `description`, `active` e `mayRequireApproval`
por ferramenta. O último campo indica que a chamada pode exigir revisão.
O servidor converte `allow` e `deny` de `/approve` em `approve` e `refuse`
no RPC, exclusivamente para pedidos `approval` com `toolName` e `id`.

Para aprovar em outra aba consulte `/pending`; o painel não armazena os
argumentos das ferramentas. Disputas pelo mesmo turno retornam 409.
Uma decisão já consumida, expirada ou de outra conversa retorna 404.
