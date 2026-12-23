# Ciel e Oh My Pi: o que as quatro wikis do Zread mostram

**Estado:** investigação comparativa, não plano de migração. O Ciel e o Oh My Pi (OMP) separam o motor de turnos da sessão que o configura e das interfaces que o controlam. A diferença mais útil para uma integração é **onde observar ou executar uma operação**. O histórico da sessão, o contexto preparado para uma chamada e os eventos que um cliente RPC recebe são representações diferentes.

## Fontes e recorte

A [auditoria documental](../auditoria-documental.md) identifica o lote local 008. As linhas 3178–3642 comparam os dois `coding-agent`; 3643–4073 tratam do motor do OMP, dos clientes RPC e do payload do Ciel. O trecho compartilhado com 011 não é uma segunda medição. A transcrição privada não é necessária para ler esta nota.

| Referência | Repositório e diretório | Versão local da wiki | Páginas |
|---|---|---|---:|
| C | Ciel `packages/coding-agent` | `2026-12-20-212921` | 29 |
| O | OMP `packages/coding-agent` | `2026-12-18-054450` | 28 |
| A | OMP `packages/agent` | `2026-12-18-061649` | 14 |
| S | OMP `sdk` | `2026-12-18-064621` | 28 |

As referências abaixo usam o número do arquivo no catálogo: A8 é a página 8 de `packages/agent`. Para localizá-la, abra `<diretório>/.zread/wiki/versions/<versão>/wiki.json` e siga `pages[].file`. Os identificadores são de gerações locais, não revisões Git. O ponteiro `.zread/wiki/current` pode mudar. Os caminhos do OMP são relativos ao clone externo, nunca dependências do Ciel.

**Limite:** o quadro resume o que as wikis destacaram. Ausência de um capítulo não demonstra ausência de funcionalidade. Não houve comparação de velocidade, custo ou qualidade entre modelos. As verificações de código estão separadas abaixo.

## O que cada `coding-agent` acrescenta ao motor

| Tema | Ciel | Oh My Pi |
|---|---|---|
| Sessão | `AgentSession` reúne serviços ligados ao diretório, ferramentas e ciclo do pedido. Persistência em árvore JSONL (C9–10). | `AgentSession` coordena o loop, a fila e a retomada. A folha seleciona o caminho da árvore; `reset_boundary` limita a reconstrução após `/clear` (O7–8). |
| Execução | TypeScript controla o turno; a ponte Go gerencia a comunicação com o executor Rust. CodeMode combina ferramentas em QuickJS/WASM (C15–16). | Shell persistente, kernels Python e JavaScript e trabalhos assíncronos com acompanhamento comum (O11). |
| Edição | `edit` valida substituições textuais únicas e não sobrepostas contra o arquivo original (C14). | O motor compartilha o estado de leitura entre formatos como `hashline` e `ast_edit`. As referências de linha permitem detectar conteúdo desatualizado (O10). |
| Descoberta | Seções do prompt recebem atualizações incrementais. O catálogo sob demanda seleciona nomes e permite busca por `ciel_skill_search` (C18, C23). | Um registro de capacidades combina fontes de skills, templates e comandos slash, com prioridade e deduplicação (O17–18). |
| Memória | Exposição de ferramentas e recursos MCP, com seleção por ferramenta (C17). Isso não equivale a uma política automática de retenção. | Um backend ativo por vez: `off`, `local`, `hindsight`, `mnemopi` ou `sharpshooter`. A implementação determina a disponibilidade de `retain`, `recall` e `reflect` (O21). |
| Supervisão | Guardian deriva orientações de eventos; os controles de modo e a política de execução aplicam restrições independentemente do texto (C20). | Advisor e Watchdog incluem observação por agente separado, regras para aceitar sugestões e formas de entregá-las à sessão (O22). |
| Delegação | `ciel_delegate` limita investigações paralelas a leitura; `subagent` usa perfis; `ciel_map` consulta um índice do projeto (C21). | `task` delega trabalho; Agent Hub observa os agentes. IRC permite comunicação entre pares; Goal acompanha objetivos e orçamento (O23–24). |
| Colaboração | A wiki distingue clientes do mesmo motor: terminal, execução não interativa, RPC e SDK (C24–27). | Um processo hospedeiro mantém a sessão e transmite réplicas a participantes remotos. Compartilhar uma sessão em execução difere de exportá-la (O25). |

**Exemplo de contexto.** No catálogo compacto do Ciel, `a2a` não seleciona `a2a-cli`: o código compara nomes normalizados inteiros e limita a três os itens apresentados. Isso explica a seleção observada sem atribuí-la a uma inferência. Ver [`CielSkills.compact`](../../packages/coding-agent/src/core/tools/ciel-skills.ts) e [descoberta e seleção](../decisoes/008-descoberta-e-selecao.md).

**Compactação.** C19 descreve seleção do ponto de corte, resumos de ramo e rastreamento de operações em arquivos. O20 distingue resumo pelo provedor (`remote`), documento de transferência (`handoff`), seleção por relevância (`spotlight`), redução estrutural (`shake`), seleção de turnos por modelo menor (`smolscan`) e representação visual (`snapcompact`). Essas estratégias preservam informações diferentes. A lista não demonstra qual delas reduz custo sem prejudicar a retomada.

## Motor: onde a conversa vira uma requisição

Considere uma ferramenta que devolve uma saída extensa. O registro persistido pode guardar o resultado, a interface pode exibir só um trecho e a chamada seguinte pode receber uma versão compactada. Contar cartões do HTML não determina o que chegou ao modelo.

1. **Histórico.** `AgentMessage[]` pode conter tipos próprios da aplicação. Uma entrada pode ser descartada ou convertida para outro papel antes de chegar ao provedor (A8, A10).
2. **Preparação.** No OMP, `transformContext` atua sobre as mensagens internas, `convertToLlm` produz mensagens aceitas pelo modelo e `transformProviderContext` recebe o contexto já montado. `beforeModelCall` pode impedir o despacho (A8–9; OMP `packages/agent/src/agent-loop.ts:1634,2300–2335`). É uma sequência de callbacks do motor, não o registro de plugins da aplicação.
3. **Observação no Ciel.** O [loop](../../packages/agent/src/agent-loop.ts) também chama `transformContext` e `convertToLlm`. Em [`AgentSession`](../../packages/coding-agent/src/core/session/agent-session.ts), `onPayload` recebe o objeto do provedor e aplica o manipulador anterior antes de chamar `writePayload`. O [trace](../../packages/coding-agent/src/core/diagnostics/run-trace.ts) só grava esse objeto com `CIEL_TRACE_PAYLOAD=1`. Isso não recupera chamadas passadas nem prova que o servidor recebeu os bytes.

Para conferir uma injeção de skill, use uma sessão descartável e entradas sintéticas com e sem o nome da skill. Compare a seção registrada, a requisição correspondente em `.payload.ndjson` e os contadores do provedor. Não publique nem indexe os payloads. Consulte [observabilidade](../arquitetura/observabilidade.md).

**Execução de ferramentas.** A11–14 distinguem efeitos (`read`, `write`, `exec`), validação de argumentos, concorrência e execução especulativa. Nesta última, uma ferramenta autorizada pode iniciar trabalho com argumentos parciais. O motor confronta a chamada final com a antecipada e decide se aproveita ou descarta o trabalho. Descartar um resultado não desfaz automaticamente um efeito externo. A documentação não justifica antecipar escritas no Ciel.

## Integração: SDK, RPC e ferramentas do hospedeiro

O SDK TypeScript incorporado à aplicação e os clientes de `sdk/` do OMP não são a mesma coisa. O primeiro cria uma sessão no processo (O5, C27). Os clientes Go, Python e Rust controlam `omp --mode rpc` por JSONL em `stdin` e `stdout` (S1–5). Um esquema comum gera tipos e métodos; cada linguagem implementa o transporte (S6–8). O cliente não substitui o motor.

| Pergunta | Evidência no OMP | Contraponto verificado no Ciel |
|---|---|---|
| Quem inicia o processo? | `Start` inicia o filho; `NewClient` usa canais fornecidos pelo chamador (S26; `sdk/go/omp-rpc/client.go:157–172`). | O [cliente Go existente](../../go/internal/rpc/client.go) já inicia e controla o runtime Node. Não seria necessário criar um cliente do zero. |
| Como obter o histórico? | `get_messages` ou `get_messages_page` com cursor. O cliente Go pode paginar sob protocolo v2 (S9, S14, S26). | O [contrato RPC](../../packages/coding-agent/src/modes/rpc/rpc-types.ts) declara `get_messages` e `export_html`. Mensagens, HTML e payload têm finalidades distintas. |
| Quando o trabalho terminou? | Aceite, `prompt_result` por pedido e `session_settled` por sessão são sinais diferentes. Um trabalho assíncrono pode sobreviver à resposta (S12–13). | O [modo RPC](../../packages/coding-agent/src/modes/rpc/rpc-mode.ts) trata `agent_settled`. A diferença de nome não significa ausência de estabilização. Um comando local já tratado não promete outro evento. |
| Onde roda uma ferramenta externa? | O hospedeiro anuncia `set_host_tools`, recebe `host_tool_call` e devolve `host_tool_update` e `host_tool_result` (S16; `sdk/go/omp-rpc/hosttools.go:49`). | Os [leitores Go](../decisoes/003-leitores-go.md) usam manifesto e execução local. Não implementam o canal bidirecional completo de Host Tools. |
| Quem atende recursos virtuais? | O hospedeiro pode servir esquemas como `notes://` por callbacks (S17). O roteador interno da aplicação é outra camada (O27). | Expor uma fonte como URI é uma possibilidade de integração, não uma capacidade demonstrada dos leitores Go. |

O `tui.ts` do `ciel-export` ilustra a direção inversa: o OpenCode fornece uma sessão pela sua API e o plugin chama Go para renderizar. O subprocesso não determina a fidelidade dos dados; a API de origem e as transformações determinam o recorte. Ver [runtimes e exportação](runtimes-dos-agentes.md), [SDK do OMP](oh-my-pi-sdk.md) e [protocolos do Ciel](../arquitetura/protocolos.md).

## Onde a documentação gerada induziu a erro

- **Ciel, C6:141–150.** A wiki generaliza o ramo ativo para toda exportação. O [JSONL](../../packages/coding-agent/src/core/session/session-export.ts) percorre `getBranch()`. O [HTML](../../packages/coding-agent/src/core/export-html/index.ts) recebe `getEntries()` e `getLeafId()`: pode incluir outros ramos. Antes de compartilhar, confira a árvore, não apenas a conversa visível.
- **OMP, catálogo O.** A falta de uma página dedicada à exportação não significa que ela inexista. O clone contém `/export` em `packages/coding-agent/src/slash-commands/builtin-collaboration.ts:211–222` e `exportHtml` em `packages/coding-agent/src/modes/rpc/rpc-client.ts:1256`.
- **Ciel, comparação original do SDK.** Procurar apenas em `packages/coding-agent` não bastava para encontrar `go/internal/rpc/client.go`. O escopo de uma wiki de pacote não é o monorepositório inteiro.

## Hipóteses para reabrir, não tarefas aprovadas

| Pergunta | Como decidir |
|---|---|
| Uma memória integrada recuperaria decisões melhores que a consulta explícita? | Comparar recuperação e retenção nos mesmos casos, medindo acertos, ruído, custo e exposição de dados. |
| Um supervisor semântico complementaria o Guardian? | Reproduzir desvios conhecidos e casos corretos. Medir falsos bloqueios, correções úteis, latência e tokens adicionais. |
| Edição ancorada, trabalhos assíncronos ou novas estratégias de compactação ajudariam? | Isolar uma mudança por ensaio. Testar respectivamente arquivo alterado após leitura, cancelamento sem trabalho órfão e preservação de evidências após retomada. |
| Faz falta ampliar o RPC? | Primeiro identificar uma operação que os leitores e eventos atuais não atendam. Só então testar correlação, cancelamento, entrega parcial e erro, inclusive com subagentes. |

Nada nesta comparação habilita integrações externas, altera padrões do runtime ou autoriza migrações.
