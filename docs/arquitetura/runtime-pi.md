# Do pedido à estabilização

O Pi fornece o ciclo do agente, provedores, API de extensões e componentes do terminal. O Ciel mantém esse runtime no checkout: não instala uma segunda camada de agente sobre ele. A [sessão](../../packages/coding-agent/src/core/session/agent-session.ts) coordena os clientes, não o editor da TUI.

1. O [SDK](../../packages/coding-agent/src/core/sdk.ts) monta serviços e seleção inicial. Registrada não significa selecionada; uma ferramenta selecionada pode ficar oculta ou indisponível no modo atual. Compare `getActiveToolNames()`, `getCallableToolNames()` e as declarações da requisição.
2. `prompt()` reconhece os [comandos da sessão](../../packages/coding-agent/src/core/terminal/slash-commands.ts) antes do enfileiramento. Por exemplo, `/mode` emite `ciel_status` sem chamar o modelo. A [impressão](../../packages/coding-agent/src/modes/print-mode.ts) escreve o estado na saída padrão e o aviso de conclusão de um plano em `stderr`. Uma mensagem normal passa pelos manipuladores de entrada, preparação de contexto, autenticação e `_startRun`. O agente pode fazer várias inferências intercaladas com ferramentas.
3. O Ciel compõe as instruções de modo, perfil e Guardian no contexto do pedido. Confira o [perfil efetivo](../perfis-de-modelo.md), não apenas o texto de uma resposta antiga.
4. `turn_end` não encerra o pedido. Mesmo após `agent_end` pode haver retry, recuperação de contexto, revisão de plano ou continuação. `_emitAgentSettled` tenta aplicar o modo pendente antes dos observadores de `agent_settled`; recarga solicitada e ações adiadas vêm depois. Bash independente, inventário, compactação e recarga também podem impedir a aplicação até terminarem.

Exemplo: solicitar Análise durante uma delegação não retira ferramentas do filho nem muda a resposta final do pai. Para interromper, use Esc. A próxima inferência de um novo pedido deve refletir o modo efetivado. Confira [transições](../../packages/coding-agent/test/suite/mode-transition.test.ts) e [delegação](../../packages/coding-agent/test/suite/native-subagent.test.ts).

## Onde fica cada função do núcleo

Em [`src/core/`](../../packages/coding-agent/src/core/), só o [SDK](../../packages/coding-agent/src/core/sdk.ts) que monta a sessão e o [índice interno](../../packages/coding-agent/src/core/index.ts) ficam na raiz. A entrada pública do pacote continua em [`src/index.ts`](../../packages/coding-agent/src/index.ts). Para acrescentar uma função, procure primeiro o módulo que já responde por ela.

| Diretório em `core/` | Responsabilidade |
| --- | --- |
| [`session/`](../../packages/coding-agent/src/core/session/) | Coordenar turnos, gravar e retomar a conversa, exportar o ramo. |
| [`session/modes/`](../../packages/coding-agent/src/core/session/modes/) | Aplicar Análise, Planejamento e Implementação e acompanhar os planos. As interfaces de terminal, impressão e RPC ficam em [`src/modes/`](../../packages/coding-agent/src/modes/). |
| [`compaction/`](../../packages/coding-agent/src/core/compaction/) | O [compactador](../../packages/coding-agent/src/core/compaction/compaction.ts) resume o trecho antigo; [checkpoint.ts](../../packages/coding-agent/src/core/compaction/checkpoint.ts) seleciona os arquivos confirmados. A [extensão de compactação](../../packages/coding-agent/src/extensions/compaction.ts) cuida de `/compact-review` e das opções de modelo e tamanho. A sessão continua responsável pelo corte e pela gravação. |
| [`/summarize`](../../packages/coding-agent/src/extensions/session-summary.ts) | O [resumo incremental](../../packages/coding-agent/src/core/compaction/session-summary.ts) considera também as mensagens recentes e as tarefas do ramo. A entrada `custom` não participa do contexto. O [painel](../../packages/coding-agent/src/modes/interactive/components/session-summary.ts) mostra o Markdown. Apenas `inject` inclui o texto na cópia enviada ao modelo durante o próximo pedido. |
| [`delegation/`](../../packages/coding-agent/src/core/delegation/) | Delegar tarefas e acompanhar subagentes. |
| [`tools/`](../../packages/coding-agent/src/core/tools/) | Definir e selecionar ferramentas, inclusive chamadas aninhadas. [`renderers/`](../../packages/coding-agent/src/core/tools/renderers/) cuida da apresentação. |
| [`extensions/`](../../packages/coding-agent/src/core/extensions/) | Carregar extensões e entregar eventos. O registro das extensões embutidas fica em [`src/extensions/index.ts`](../../packages/coding-agent/src/extensions/index.ts). |
| [`resources/`](../../packages/coding-agent/src/core/resources/) | Descobrir pacotes e skills, identificar a origem e conflitos entre recursos. |
| [`prompts/`](../../packages/coding-agent/src/core/prompts/) | Compor instruções, modelos de texto e informações do ambiente. Os textos ficam em [`prompts/`](../../packages/coding-agent/prompts/). |
| [`governance/`](../../packages/coding-agent/src/core/governance/) | Tratar confiança, orientação do Guardian e pedidos de aprovação. A política em Go decide. |
| [`execution/`](../../packages/coding-agent/src/core/execution/) | Executar comandos e conectar a sessão aos serviços nativos. |
| [`git/`](../../packages/coding-agent/src/core/git/) | Consultar mudanças, salvar pontos de restauração e tratar merges. |
| [`models/`](../../packages/coding-agent/src/core/models/) | Carregar o catálogo, resolver modelos e administrar o cache. [`providers/`](../../packages/coding-agent/src/core/models/providers/) reúne a integração dos provedores. |
| [`auth/`](../../packages/coding-agent/src/core/auth/) | Gerenciar credenciais e identidade do cliente. |
| [`settings/`](../../packages/coding-agent/src/core/settings/) | Ler, validar e aplicar configurações e valores padrão. |
| [`mcp/`](../../packages/coding-agent/src/core/mcp/) | Configurar servidores MCP e sua exposição ao agente. |
| [`terminal/`](../../packages/coding-agent/src/core/terminal/) | Definir atalhos e comandos, fornecer dados do rodapé e controlar a saída padrão. |
| [`diagnostics/`](../../packages/coding-agent/src/core/diagnostics/) | Registrar tempos, consumo, falhas e relatórios de execução. |
| [`export-html/`](../../packages/coding-agent/src/core/export-html/) | Converter a sessão e os resultados das ferramentas em HTML. |

## Catálogo de modelos

O [runtime](../../packages/coding-agent/src/core/models/model-runtime.ts) começa com os modelos empacotados e restaura os dados locais da mesma origem. Na abertura interativa, provedores configurados compartilham a consulta ao [models.dev v2](https://models.dev/experimental/v2.0/api.json) se a última verificação tiver quatro horas ou mais. Não há consulta periódica. `ciel update --models` força a revalidação; `--offline` impede a consulta na inicialização.

O [catálogo em runtime](../../packages/ai/catalog/runtime.ts) reaproveita as regras de geração, incluindo [família e versão do Claude](../../packages/ai/catalog/families/anthropic.ts). O [adaptador](../../packages/coding-agent/src/core/models/providers/remote-catalog-provider.ts) restringe APIs e endereços aos já presentes no provedor local. O pedido público não leva credenciais. Respostas inválidas não substituem o cache. OpenRouter personaliza a lista local pela chave; Radius usa seu gateway. NVIDIA e Vercel dependem de fontes próprias do build.

## Pacotes herdados

A dependência do Pi é código do repositório, não do npm: os nomes `@earendil-works/*` resolvem para `packages/`. Todos os nove pacotes são necessários. A [ADR-001](../decisoes/001-pi-como-base.md) registra a escolha; a [sincronização](../ciel.md#sincronizar-com-o-pi) explica como trazer correções.

| Pacote | Papel | Usado por |
| --- | --- | --- |
| [`pi-coding-agent`](../../packages/coding-agent/README.md) | CLI, `AgentSession`, ferramentas e extensões | Entrada do Ciel |
| [`pi-agent-core`](../../packages/agent/README.md) | Ciclo do agente | `pi-coding-agent` |
| [`pi-ai`](../../packages/ai/README.md) | Provedores e catálogo de modelos | `pi-agent-core`, `pi-coding-agent` |
| [`pi-tui`](../../packages/tui/README.md) | Componentes do terminal | `pi-coding-agent` |
| [`pi-schema`](../../packages/schema/README.md) | Validação de JSON Schema | `pi-ai`, `pi-agent-core`, `pi-mcp`, `pi-coding-agent` |
| [`pi-telemetry`](../../packages/telemetry/README.md) | Contratos e renderização de telemetria | `pi-ai`, `pi-coding-agent` |
| [`pi-mcp`](../../packages/mcp/README.md) | Cliente MCP | `pi-agent-core`, `pi-coding-agent` |
| [`pi-codemode`](../../packages/codemode/README.md) | JavaScript isolado para compor ferramentas | `pi-agent-core`, `pi-coding-agent` |
| [`pi-env`](../../packages/env/README.md) | Daemon Rust | `ciel-map` e `ciel-executor`, em Go; o runtime TypeScript não o importa |

O Ciel não lê a pasta `.pi/` de um projeto. Prompts e skills deste repositório ficam em `.ciel/`.
