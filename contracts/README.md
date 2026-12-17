# Contratos do Ciel

## Estado da sessão

`ciel state` inicia o [RPC JSONL](../packages/coding-agent/docs/rpc.md) do
checkout com `--no-extensions --no-session`. `state --continue` substitui
`--no-session` por `--continue`. A CLI envia `{"id":"1","type":"get_state"}`
seguido de LF e fecha a entrada após a resposta. O cliente Go também pode
consultar a sessão durante um turno.

O cliente aceita LF e CRLF, ignora eventos e respostas de outros IDs e exige
`command: "get_state"`, `success: true` e `data.sessionId` não vazio. A saída é
um objeto JSON com `sessionId`, `messageCount` e, quando disponíveis,
`sessionFile` e `model.{provider,id}`. Erros vão para stderr com saída não zero.
Veja o [fluxo de teste](../testdata/rpc/state.jsonl).

## Turnos em uma sessão RPC

`ciel prompt` inicia um único processo com `--no-extensions` para todas as
mensagens da invocação. Cada comando recebe um ID único naquele processo.
O cliente confere ID e nome da resposta. Eventos não identificam o comando;
por isso um segundo prompt simultâneo na mesma sessão retorna `ErrBusy`.
Consultas de estado e `abort` podem ocorrer durante o turno.

- `handled` completa o pedido sem exigir um evento final. `started` e `queued`
  exigem o aceite e `agent_settled`, em qualquer ordem. `agent_end` pode
  anteceder uma nova tentativa ou compactação.
- Em texto, a CLI mostra os blocos de texto da última mensagem completa do
  assistente por turno. Com `--json`, escreve os [eventos do runtime](../packages/coding-agent/docs/json.md)
  em ordem, sem respostas de controle. Diagnósticos ficam em stderr.
- Recusa do prompt, erro final do provedor, resposta truncada ou perda de
  conexão encerram a sequência com erro. Não há reenvio automático pelo Go.
- Cancelamento envia `abort` e espera a confirmação e o fim do turno por até
  dois segundos. Sem confirmação, descarta-se a conexão para impedir que um
  evento atrasado finalize outro turno. Ao fechar, o cliente envia EOF e
  aguarda até dois segundos antes de encerrar à força um processo travado.

## Modos e instruções

`/ciel modo analise|plan|build|status` e `/ciel instrucoes on|off|status`
emitem `{"type":"ciel_status","text":"…"}` antes da resposta `handled`.
O texto não entra no contexto do modelo. `status` apenas consulta; uma
alteração exige a sessão ociosa e cria uma entrada `custom` no ramo, mesmo
antes da primeira conversa. A última entrada de cada tipo no ramo determina
o estado:

- `ciel-modo`: `{"mode":"ask"}`, `{"mode":"plan"}` ou `{"mode":"build"}`.
  `ask`, `analise` e `análise` selecionam Análise. O padrão é Build; uma
  entrada de modo corrompida seleciona Análise.
- `ciel-instrucoes-do-modelo`: `{"enabled":true}` ou `{"enabled":false}`.
  O padrão é ligado. O modelo selecionado determina o perfil.

`evaluate.call.mode` é obrigatório. Em `ask` e `plan`, o Go exige `builtin:true`,
sem indicação destrutiva, e aceita apenas `read`, `ls`, `find`, `grep`,
`ciel_skill_search` e `ciel_consulta`. A sessão verifica a identidade da
implementação antes de afirmar a procedência. Ferramentas de extensões com
o mesmo nome são bloqueadas. Modo ausente ou desconhecido resulta em `deny`.
O comando `/ciel mudancas` requer Build.

Com CodeMode ativo, a sessão oferece `ciel_consulta` em Análise e Plan.
O script usa o mesmo executor isolado, sem `models.*` nem persistência
de `store()`. Só pode chamar leitores nativos ativos; cada chamada aninhada
passa pela mesma política.

## Governança e aprovações

`make build` cria `ciel-policy` junto à CLI. A sessão usa JSONL em stdin/stdout
privados, uma solicitação por vez, IDs numéricos crescentes e limite de 4 MiB
por solicitação. O avaliador recebe ferramenta, diretórios, caminho, comando
efetivo e indicação de operação destrutiva. Não recebe o conteúdo de `write`
ou as substituições de `edit`. A inspeção tem prazo de três segundos; a sessão
descarta a conexão se não obtiver resposta válida em cinco segundos. Não há
reenvio da operação afetada.

1. `evaluate` recebe os dados da operação e as entradas `ciel-aprovacao` do
   ramo ativo em ordem. `allow` libera a chamada. `deny` prevalece sobre todas
   as outras regras. `prior-refusal` mantém uma recusa explícita e `prior`
   mantém um bloqueio sem atribuí-lo ao usuário.
2. `ask` e `review` exigem uma escolha, com todos os motivos no mesmo diálogo.
   A sessão envia `answer` com `ticket` igual ao ID de `evaluate`. O Go consome
   o pedido antes de responder e repete a inspeção ao aprovar. Se os achados
   mudarem, a ação é cancelada. Só `approved` após **Permitir** autoriza.
3. **Negar** grava `ids`, `refused: true` e `explicit: true`. A chave de uma
   ação inclui diretório, regra e recursos, sem o ID transitório da chamada.
   `/ciel reabrir <id>` envia `reopen` e grava `refused: false` apenas se o
   ramo contiver a recusa. Isso permite nova revisão. Encerrar o seletor,
   expirar, abortar ou perder o avaliador não cria recusa.
4. Os registros `ciel-decisao` e `ciel-aprovacao` usam o escritor da sessão.
   A auditoria contém ferramenta, `toolCallId`, `parentToolCallId` quando
   houver, resultado, regras e motivos estáticos. Os detalhes de revisão
   não são copiados para a auditoria. Ações comuns liberadas não geram entrada.

O RPC reutiliza `extension_ui_request` com `method: "select"` e prazo de
120 segundos. A resposta é `{"type":"extension_ui_response","id":"…","value":"Permitir"}`
ou `"Negar"`; só a primeira resposta do diálogo vale. `abort_bash` interrompe
o Bash direto e `abort` interrompe o turno. O cliente `ciel prompt` define
`CIEL_RPC_HEADLESS=1`; assim como impressão e JSON, bloqueia sem abrir diálogo.

Diferenças em relação ao `ciel-pi`: proteção do perfil Ciel inteiro, parser
Bash em Go, revisão obrigatória de PowerShell e de mutações MCP reconhecidas,
incluindo ferramentas com `destructiveHint`. `secure_sudo` pede aprovação para
o programa resolvido e o vetor de argumentos após os hooks. A autenticação usa
o auxiliar local do sudo; o prazo padrão é 300 s, entre 1 e 1800 s.
Regras e limites em [SECURITY.md](../SECURITY.md).

## Servidor local

`ciel-server` escuta em `127.0.0.1` e imprime a URL na primeira linha.
`GET /healthz` retorna HTTP 200 e `{"status":"ok"}`. Indica que o servidor
está atendendo; não inicia o runtime nem consulta provedores.

## Executor privado

`CIEL_EXECUTOR=rust` seleciona as oito implementações nativas. Uma lista
separada por vírgulas seleciona ferramentas individuais. A seleção não altera
a lista de ferramentas ativas. `make build-executor` compila Go e o daemon de
desenvolvimento em `packages/env/daemon/target/debug`.

Uma conexão privada por sessão, com frames binários de até 16 MiB. O Go reserva
o ID 1 para `hello`, exige protocolo 1, versão não vazia e recurso `process`.
O prazo de abertura é 5 s. Pings a cada 5 s detectam 30 s de silêncio. Eventos
podem se intercalar, mas cada ID recebe um único resultado ou erro. Sem resposta
ao cancelamento em 2 s, a sessão descarta a conexão. A perda invalida todos os
identificadores de arquivo e cancela as chamadas pendentes. Uma escrita pode
ter sido aplicada parcial ou integralmente; não há repetição automática.

O [protocolo binário](../packages/env/docs/protocol.md) possui semântica própria
para `scanLines`: a contagem descarta o BOM inicial. Para reproduzir a CLI,
o adaptador usa `open`, `pread` e `close` na mesma conexão e passa os bytes
à ferramenta `read`. O caminho nativo aceita arquivos regulares. `write` e
`edit` escrevem blocos de até 256 KiB. `ls` usa os metadados de `readdir`
e resolve links separadamente.

`find` e `grep` conservam `fd` e `rg`. `process` transmite bytes de stdout e
stderr e encerra o grupo quando o líder sai, inclusive processos de fundo que
manteriam os canais abertos no Node. O Bash do modelo usa `timeout` explícito
ou `CIEL_BASH_TIMEOUT_SECONDS` (padrão 600). Após timeout confirmado, a saída
parcial acompanha o erro e o daemon aceita outro comando. O Bash direto da
sessão continua com cancelamento manual.

## Inventário Git

`/ciel mudancas` retorna `handled` e uma mensagem `ciel-mudancas`. O conteúdo
vai para a sessão e aparece na saída de texto do Go e do modo `-p`. Não inicia
um turno. Compara somente um ancestral registrado como `ciel-git-checkpoint`
no mesmo diretório, referência Git e ramo da sessão. A coleta exige a raiz do
projeto e limita a soma das saídas a 128 KiB e o tempo a 8 s. Não inspeciona
submódulos, não executa hooks e omite `status` se detectar filtros externos.
