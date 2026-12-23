# Diálogos e notificações por RPC

Extensões pedem interação por `ctx.ui`. No RPC, essas mensagens circulam
junto aos [comandos](rpc-commands.md) e [eventos da sessão](json.md).

- **Diálogos** (`approval`, `select`, `confirm`, `input`, `editor`): emitem `extension_ui_request` em stdout e aguardam `extension_ui_response` em stdin com o mesmo `id`.
- **Notificações** (`notify`, `setStatus`, `setWidget`, `setTitle`, `set_editor_text`): emitem `extension_ui_request` em stdout sem aguardar resposta. O cliente pode exibir ou ignorar a informação.

Os diálogos comuns usam o valor padrão quando o prazo `timeout` expira.
Para `approval`, o prazo é decidido pela governança.

## Limitações

Os seguintes métodos de `ExtensionUIContext` dependem do terminal e têm
comportamento limitado no RPC:

- `custom()` retorna `undefined`.
- `onTerminalInput()` retorna uma função de cancelamento sem efeito.
- `setWorkingMessage()`, `setWorkingVisible()`, `setWorkingIndicator()`, `setHiddenThinkingLabel()`, `setFooter()`, `setHeader()`, `addAutocompleteProvider()`, `setEditorComponent()` e `setToolsExpanded()` não têm efeito.
- `getEditorText()` retorna `""` e `getEditorComponent()` retorna `undefined`.
- `getToolsExpanded()` retorna `false`.
- `pasteToEditor()` delega a `setEditorText()` sem o tratamento de colagem do terminal.
- `getAllThemes()` retorna `[]` e `getTheme()` retorna `undefined`.
- `setTheme()` retorna `{ success: false, error: "Theme switching not supported in RPC mode" }`.

No RPC interativo, `ctx.mode` é `"rpc"` e `ctx.hasUI` é `true`. Verifique
`ctx.mode === "tui"` antes de usar recursos exclusivos do terminal, como `custom()`.

## Perguntas e tarefas do ramo

No RPC interativo, `ask_question` usa `select` ou `input` com `kind: "question"`.
Responda a cada solicitação com o `id` recebido. A resposta vai para a conversa:
mesmo que o usuário escolha “Sim”, só um pedido separado de [aprovação](#approval)
pode autorizar uma operação. A extensão `question` usa `custom()` e exige o terminal.

Para consultar a lista de `tasklist` sem chamar o modelo, envie o comando local
com a sessão ociosa:

```json
{"type":"prompt","id":"tarefas-1","message":"/tarefas"}
```

A [sessão](../src/core/session/agent-session.ts) emite `ciel_status` com o resumo
em `text` e responde ao `prompt` com `handled`. Exiba o texto sem enviar
`extension_ui_response`. Não espere um `setWidget`: o painel e a navegação por
teclado são exclusivos do terminal. `/tarefas` sempre consulta a lista completa
do ramo, mesmo quando `add` ou `update` devolve só uma tarefa ao modelo.

<a id="requests-from-pi"></a>

## Solicitações do Ciel

Toda solicitação tem `type: "extension_ui_request"`, um `id` único e um `method`.

### approval

Exiba o título completo e use `toolName` para identificar a ferramenta. Ofereça
**Negar** como opção inicial e **Permitir uma vez** para esta chamada.

```json
{"type":"extension_ui_request","id":"rev-1","method":"approval","toolName":"write","title":"Aprovação necessária\n\"write\"\n\"/projeto\"\n\"/fora/arquivo\"\n\"Destino fora do projeto. /fora/arquivo\"","timeout":120000}
```

```json
{"type":"extension_ui_response","id":"rev-1","decision":"approve"}
```

Quando o pedido contém o campo opcional `grant`, o cliente pode oferecer
**Permitir diretório neste ramo**. Exiba o caminho completo, as duas ferramentas,
a inclusão de subpastas e a validade após retomar o ramo. Exemplo do campo:

```json
{"grant":{"directory":"/projetos/site/src","tools":["write","edit"],"recursive":true,"scope":"branch"}}
```

Para autorizar esse escopo, devolva apenas a decisão e o ID do pedido:

```json
{"type":"extension_ui_response","id":"rev-2","decision":"grant"}
```

O alvo é determinado pelo avaliador, nunca pelo cliente. Sem oferta de
`grant`, essa resposta cancela a operação. Clientes que não oferecem a
terceira opção podem continuar usando as decisões individuais.

Use `decision: "refuse"` para negar ou `cancelled: true` para fechar sem
decisão. Ao expirar, a governança encerra a espera e ignora respostas tardias.
O campo `timeout` permite ao cliente mostrar a contagem regressiva; não envie
`cancelled: true` só porque a contagem chegou a zero. O evento de envio do
pedido não confirma que o cliente o exibiu. Texto livre, `value` e `confirmed`
não autorizam a operação. O Go
reavalia a chamada antes da execução. Consulte o
[contrato de aprovação](../../../contracts/README.md#governança-e-aprovações).

### select

Peça ao usuário que escolha uma opção. `timeout` indica milissegundos; ao
expirar, o agente recebe `undefined`. Perguntas do modelo usam `kind: "question"`
em `select` ou `input`. Na seleção de confiança (`kind: "project_trust"`),
exiba `labels[i]` e devolva o identificador `options[i]`.

```json
{
  "type": "extension_ui_request",
  "id": "uuid-1",
  "method": "select",
  "kind": "question",
  "title": "Pergunta do modelo · Qual formato?",
  "options": ["JSON", "Markdown", "Escrever outra resposta"],
  "timeout": 10000
}
```

Responda com `value` (a opção selecionada) ou `cancelled: true`.

### confirm

Peça uma confirmação simples de sim ou não.

```json
{
  "type": "extension_ui_request",
  "id": "uuid-2",
  "method": "confirm",
  "title": "Limpar a sessão?",
  "message": "Todas as mensagens serão perdidas.",
  "timeout": 5000
}
```

Responda com `confirmed: true`, `confirmed: false` ou `cancelled: true`.

### input

Solicite uma resposta livre.

```json
{
  "type": "extension_ui_request",
  "id": "uuid-3",
  "method": "input",
  "title": "Informe um valor",
  "placeholder": "Sua resposta"
}
```

Responda com `value` (o texto digitado) ou `cancelled: true`.

### editor

Abra um editor de várias linhas. O conteúdo inicial é opcional.

```json
{
  "type": "extension_ui_request",
  "id": "uuid-4",
  "method": "editor",
  "title": "Editar texto",
  "prefill": "Linha 1\nLinha 2\nLinha 3"
}
```

Responda com `value` (o texto editado) ou `cancelled: true`.

### notify

Exiba uma notificação sem enviar resposta.

```json
{
  "type": "extension_ui_request",
  "id": "uuid-5",
  "method": "notify",
  "message": "Comando bloqueado pelo usuário",
  "notifyType": "warning"
}
```

`notifyType` aceita `"info"` (padrão), `"warning"` ou `"error"`.

### setStatus

Defina ou remova um indicador no rodapé.

```json
{
  "type": "extension_ui_request",
  "id": "uuid-6",
  "method": "setStatus",
  "statusKey": "my-ext",
  "statusText": "Turno 3 em andamento"
}
```

Omita `statusText` para remover o indicador dessa chave.

### setWidget

Defina ou remova um bloco de texto acima ou abaixo do editor.

```json
{
  "type": "extension_ui_request",
  "id": "uuid-7",
  "method": "setWidget",
  "widgetKey": "my-ext",
  "widgetLines": ["Tarefas: 1/2", "Em andamento · Conferir alterações"],
  "widgetPlacement": "aboveEditor"
}
```

Omita `widgetLines` para remover o bloco. `widgetPlacement` aceita `"aboveEditor"`
(padrão) ou `"belowEditor"`. O RPC aceita apenas listas de textos e ignora
funções que criam componentes.

### setTitle

Defina o título da janela ou aba do terminal.

```json
{
  "type": "extension_ui_request",
  "id": "uuid-8",
  "method": "setTitle",
  "title": "Ciel - meu projeto"
}
```

### set_editor_text

Defina o texto do editor de entrada.

```json
{
  "type": "extension_ui_request",
  "id": "uuid-9",
  "method": "set_editor_text",
  "text": "Texto inicial"
}
```

<a id="responses-to-pi"></a>

## Respostas ao Ciel

Responda apenas aos diálogos, com o mesmo `id` do pedido. Para `approval`,
use exclusivamente [decisão ou cancelamento](#approval).

### Valor (select, input, editor)

```json
{"type": "extension_ui_response", "id": "uuid-1", "value": "Markdown"}
```

### Confirmação (confirm)

```json
{"type": "extension_ui_response", "id": "uuid-2", "confirmed": true}
```

### Cancelamento de qualquer diálogo

Feche o diálogo. `select`, `input` e `editor` retornam `undefined`; `confirm`
retorna `false`. Em `approval`, a operação é cancelada sem registrar recusa.

```json
{"type": "extension_ui_response", "id": "uuid-3", "cancelled": true}
```

## Exemplo

Veja o [cliente RPC](../examples/rpc-extension-ui.ts) e a
[extensão de demonstração](../examples/extensions/rpc-demo.ts).

Os tipos de pedido e resposta estão em [`rpc-types.ts`](../src/modes/rpc/rpc-types.ts).
Veja também [interfaces e modos](extensions.md#ui-and-modes).
