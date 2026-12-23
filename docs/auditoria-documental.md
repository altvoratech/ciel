# Auditoria documental do Ciel — 21/12/2026

Base: `a79eba956`. Inventário temático, não certificação de cada afirmação nem medição de uso. Os números identificam `session-transcripts/session-transcripts-NNN.txt` locais, **não** IDs persistentes. Conteúdo privado não acompanha este documento. Para repetir, localize o trecho pelo tema e confira a implementação e o teste indicados. Os textos podem ser reagrupados numa nova extração.

## Fontes e classificação

| Lote | Sessões | Pista (linha) | Resultado confrontado com o checkout |
|---|---:|---|---|
| 000 | 12 | CodeMode 652; recuperação 1001 | Implementado: seleção de ferramentas; causa da corrupção não confirmada. Ver `docs/ciel.md`, CodeMode. |
| 001 | 2 | Tamanho do mapa 822; instruções 1225 | Implementado: índice e perfis. Medidas antigas não definem limites atuais (`TESTING.md`, `docs/perfis-de-modelo.md`). |
| 002 | 8 | OpenCode 3; perguntas e tarefas 1802 | Implementado: `ask_question` e `tasklist` nativos; OpenCode é referência, não dependência (`src/core/session/agent-session.ts`, no pacote coding-agent). |
| 003 | 7 | Comparação de investigação 1652; planos 1794 | Implementado: consulta de projeto e biblioteca de planos (`docs/uso.md`). Não deduzir equivalência com outro agente. |
| 004 | 10 | Eventos e payload 1459–1528 | Implementado: trace; opcional: payload (`packages/coding-agent/src/core/diagnostics/run-trace.ts`). |
| 005 | 2 | Integração nativa 123; recuperação 535 | Decisão mantida: não depender de extensões externas para o núcleo. Leitores experimentais (`plan/regressao-07496860a.md`, item 2 das decisões). |
| 006 | 1 | Perfis, validação e ensaios 3039–3101 | Implementado: composição por modelo. Resultados limitados aos ensaios em `docs/perfis-de-modelo.md`. |
| 007 | 2 | Prompt desatualizado 31–44 | Proposta histórica; verificar o pedido efetivo, não a captura antiga (`test/suite/agent-session-modes.test.ts` no pacote). |
| 008 | 1 | Runtimes 4115; obrigações 5486; testes 6948 | Implementados: concessões e troca adiada. Proposta: obrigações persistentes. Ver `contracts/README.md` e `packages/coding-agent/src/core/governance/guardian.ts`. |
| 009 | 3 | Transcrições e busca 318–545 | Extração local implementada (`scripts/session-transcripts.ts`); qualidade de recuperação depende da representação. Integração externa não certificada aqui. |
| 010 | 1 | Lacunas 2473–2816; ramos 2827 | Divergências abaixo; fluxo nativo confirmado em `packages/coding-agent/docs/sessions.md`. |
| 011 | 1 | Integrações 481; SkillGate 5010; modos 6948 | Contexto compartilhado com 008. Não contar como segunda entrega ou novo experimento. |

**Complemento posterior à revisão:** o lote 008 também contém a [comparação das quatro wikis do Zread](investigacoes/ciel-vs-oh-my-pi-zread.md): `coding-agent` do Ciel e do Oh My Pi (3178–3642), motor `agent` e clientes `sdk` do Oh My Pi (3643–4073). A nota distingue o que as wikis descrevem das verificações no código e não altera a contagem da amostra original.

## Ancestralidade observada

Nos 50 cabeçalhos distintos, duas sessões declaram `parentSession` dentro do conjunto. Comparação dos IDs de entradas na ordem do arquivo, sem contar cabeçalhos:

| Origem → derivada | Prefixo comum | Entradas na derivada | Tratamento |
|---|---:|---:|---|
| 001, primeira → segunda | 191 | 210 | Examinar as 19 entradas próprias, sem duplicar o início. |
| 008 → 011 | 1.493 | 1.564 | O texto das linhas 2–7142 de 011 já está em 008. As 71 entradas próprias não são necessariamente novas mensagens. |

No momento da leitura havia uma folha por arquivo, calculada pelos IDs não referenciados como `parentId`. Isso não reconstitui todos os movimentos de `/tree`, nem identifica o comando usado para criar cada derivada. `parentSession` indica procedência, não distingue sozinho `/clone` de `/fork`. O 010 é uma análise posterior e não o pai registrado de 011. A sessão em andamento pode ter avançado desde a extração.

Para reauditar: agrupar por cabeçalho e origem, reconstruir o caminho da folha até a raiz por `parentId`, comparar o prefixo e verificar separadamente os eventos exclusivos. Em ramos concorrentes, não interpretar a última frase gravada como decisão global. `scripts/session-transcripts.ts` percorre mensagens textuais sem selecionar uma folha. Sem JSONL, marcar ancestralidade como não confirmada. O número do lote não é uma chave de deduplicação.

## Linha de base

A avaliação do 010 (7 completos, 5 parciais, 6 não localizados) combinou dois repositórios. Não extrapolar os 38,9% para o Ciel. Aqui a unidade é uma pergunta com fonte verificável no checkout. O catálogo cobre recursos acionáveis; decisões e investigações cobrem motivação e alternativas.

- Divergente na base, corrigido nesta revisão: aprovação única em `CHANGELOG.md` frente a `go/internal/approval/gate.go`; limiar apenas entre sessões em `TESTING.md` frente a `scripts/ciel-investigation.mjs`.
- Disperso na base, consolidado nesta revisão: leitores Go descritos no plano de regressão e no ensaio, sem caminho pelo guia; replay em `go/internal/approval/replay_test.go`; causa da falha de submissão nos testes de modos.
- Planejado: comparação autônoma 7.3 (`TODO.md`). Adiado: webchat. Fora do escopo: alterar configurações, corrigir o extrator, publicar documentos externos ou converter hipóteses em requisitos.

## Resultado e cobertura

Amostra dirigida às lacunas do 010. Critério: uma resposta explícita no guia ou índice indicado, com caminho para a implementação, teste ou evidência histórica. Não é uma contagem de todas as funcionalidades do projeto.

| Pergunta | Antes | Agora |
|---|---|---|
| Como ativar e verificar os dois leitores? | Plano de regressão e script separados | [Catálogo](arquitetura/ferramentas-nativas.md) |
| Toda aprovação é de uso único? | Changelog contradizia segurança | [Descrição corrigida](../CHANGELOG.md) |
| Quando o ensaio interrompe por custo? | Só entre sessões no guia | [Verificação periódica e limite](testes.md#ensaio-da-fase-7) |
| O que o replay mediu? | Números no teste | [Cenário e contagens](testes.md#governança-e-aprovações) |
| Por que o editor encerrava o processo? | Comportamento final documentado, causa dispersa | [Causa e regressão](decisoes/005-transicoes-de-modo.md) |
| Uma leitura de skill é obrigatória? | Proposta misturada à investigação | [Situação e hipótese](investigacoes/skillgate-guardian.md) |
| Um cliente nativo substitui o motor? | Estudos e planos separados | [SDK e fronteiras](investigacoes/oh-my-pi-sdk.md) |
| Quem fornece os dados de uma exportação? | Exemplos por projeto | [Comparação](investigacoes/runtimes-dos-agentes.md) |
| Uma cópia preserva as concessões? | Manual Pi e política separados | [Fluxo do Ciel](uso.md#ramos-e-cópias) |
| Como reconstituir decisões sem Recall? | Sem ordem de consulta consolidada | [Fontes e revisão](fontes.md) |

São dez perguntas com referência direta após a revisão, incluindo duas contradições corrigidas. O [catálogo](arquitetura/ferramentas-nativas.md) reúne 13 grupos e os dois leitores. Oito [registros](decisoes/README.md) e quatro [investigações](investigacoes/README.md) separam escolhas de hipóteses. Não há evidência suficiente para atribuir a causa de corrupção citada no 000, identificar o comando que originou cada cópia ou afirmar que os leitores já foram padrão.

### Validação desta revisão

- Manifesto e `node scripts/ciel-readers.mjs` com e sem `--tui`: perfil descartável e provedor local. A consulta devolveu o ID esperado e as métricas sem o texto privado de controle.
- Go com `-race -count=1`: RPC, histórico, aprovação, servidor, métricas, política e digest. Replay de diretórios conferido separadamente.
- 359 testes TypeScript locais aprovados: 174 de sessão, modos, compactação, controles e cópias; 24 regressões de navegação; 161 de trace, modos, delegação, Guardian, governança e MCP. Dez casos de `agent-session-tree-navigation.test.ts` foram pulados por falta de chave. Não houve ensaio pago nem certificação dos plugins externos.
- Conferência de destinos e âncoras Markdown locais, caminhos técnicos e padrões de dados privados nas adições. Links externos não foram consultados. Nenhuma mudança de runtime, perfil ou índice remoto.
