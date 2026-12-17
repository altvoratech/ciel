# Ciel — prompts, aprovações e ferramentas da conversa

17/12/2026 · referência `3856a8ce1` · continuação da [fase 7](ciel-base-enxuta-fase-7.md).

**Resultado:** etapas 0–6 concluídas e validadas offline. Os 18 prompts de
sistema ficaram menores, com as mesmas ferramentas declaradas em cada cenário.
Redução total de 20,7% em caracteres. A etapa 7.3 continua separada.

## Objetivo

Escrever em inglês as instruções e os textos operacionais do Ciel enviados ao modelo.
Usar português nos controles locais e o idioma do usuário nas perguntas, alternativas,
tarefas, atividades e respostas. Preservar dados externos, comandos, arquivos, notas,
respostas, instruções do projeto e personalizações no idioma original.

## Problemas e decisões

- A documentação `packages/coding-agent/docs/ciel/` é lida como código. Separar os
  recursos internos de `docs/`, dos templates `/nome` e dos arquivos do perfil.
  Diagnosticar recursos ausentes ou vazios. Recarregar entre pedidos, nunca no
  meio de uma sequência de ferramentas.
- Regras de engenharia, verificação, skills, mapa e CodeMode se sobrepõem. Atribuir
  cada orientação a uma origem. Aplicar apenas diferenças úteis por família.
  Planejamento e Análise não devem receber instruções de implementação. Atualizar o estado
  da conversa é diferente de escrever no projeto.
- As seções das extensões podem substituir nomes internos. Reservar as chaves do
  runtime, preservar a substituição integral explícita e o histórico incremental.
  Conferir `mcp_servers`, ferramentas indiretas e declarações após o filtro de modo.
- O texto do botão de aprovação funciona como protocolo entre TypeScript e Go.
  Usar decisões e tipos explícitos. Manter a autoridade em `internal/policy` e
  `internal/approval`, a fila e o escritor JSONL em `AgentSession`.
- `ask_question` e `tasklist` devolvem ao modelo o texto visual. Separar resultado
  estruturado, estado por ramo e apresentação. Uma pergunta nunca concede permissão.

## Execução

- [x] 0. Medir pedidos de um provedor local em perfis temporários: modos, famílias,
  ferramentas, caracteres por seção e estimativa de tokens. Isolar contexto externo.
- [x] 1. Migrar os recursos para `packages/coding-agent/prompts/` (core, modes,
  models, policy e tools), com helper em `src/config.ts` e carregador em
  `src/core/prompts/`. Reutilizar a composição por modo em `CielPreferences`
  e manter os esquemas técnicos junto às ferramentas.
- [x] 2. Unificar idioma e responsabilidades, filtrar capacidades de CodeMode/MCP,
  proteger seções, preservar `SYSTEM.md`, suplementos, prompt forçado e diffs.
- [x] 3. Distinguir aprovação, confiança e pergunta no RPC. Separar a tradução dos
  motivos e decisões. Manter aprovação única, recusa no ramo, reabertura, nova
  inspeção e bloqueio sem interface. Atualizar consumidor Go, painel e contratos.
- [x] 4. Separar perguntas e tarefas, renderizar controles em português, preservar
  texto livre, pulo, cancelamento, widget, consulta local, compactação e retomada.
- [x] 5. Revisar notas, inventário Git, mapa, relatórios, resumos, filhos e documentação.
- [x] 6. Comparar pedidos antes/depois. Testar com provedor simulado, `tmux` em
  várias larguras, `make ciel-offline`, `make verify-cli` (inclui `make check` e
  smoke), `npm run investigate` e `make test-web`.

## Aceite

Instruções próprias em inglês, sem recomendações incompatíveis nem substituições
silenciosas. Nenhuma decisão depende de tradução. Perguntas não autorizam ações.
Lista restaurada por ramo. Contexto padrão igual ou menor em condições equivalentes,
14 investigações determinísticas aprovadas, contratos e testes dos clientes verdes.
A avaliação de qualidade com modelo real é a etapa 7.3, com perfil e orçamento próprios.

## Medições de 17/12/2026

Captura do primeiro `messages[0].content` recebido por um provedor local
compatível com OpenAI, antes e depois. CLI compilada em modo de impressão,
`--no-extensions`, perfil temporário por cenário, projeto mínimo com
`package.json`, pedido “Avalie.”. Em cada modo: `gpt-6`, `claude-4`, `qwen3`,
`glm-5`, `deepseek-v4` e `local` (sem perfil). Os IDs apenas selecionam
instruções. O provedor devolve uma resposta fixa.

| Modo | Caracteres antes | Depois | Redução | Tokens estimados antes → depois |
| --- | ---: | ---: | ---: | ---: |
| Análise | 29.712 | 23.644 | 20,4% | 7.430 → 5.914 |
| Planejamento | 29.904 | 24.034 | 19,6% | 7.478 → 6.011 |
| Implementação | 39.312 | 30.742 | 21,8% | 9.830 → 7.687 |
| Total | 98.928 | 78.420 | 20,7% | 24.738 → 19.612 |

A estimativa soma `ceil(caracteres / 4)` por pedido. Não mede tokens faturados,
qualidade das respostas nem o contexto do checkout com `AGENTS.md`. A comparação
dos nomes, ordem e quantidade de ferramentas não encontrou diferenças.

| Seção, em caracteres | Análise | Planejamento | Implementação |
| --- | ---: | ---: | ---: |
| `ciel` | 1.677 → 953 | 1.677 → 953 | 3.081 → 1.978 |
| `rules` | 954 → 703 | 954 → 703 | 1.300 → 1.049 |
| `ciel-modo` | 167 → 205 | 199 → 270 | ausente |
| `tools` | 348 → 348 | 348 → 348 | 392 → 392 |

As instruções de leitura ficaram mais explícitas: atualizar a conversa é
permitido; mudar o projeto ou executar shell, mesmo indiretamente, é proibido.
Em Implementação, o provedor recebeu `read`, `bash`, `edit`, `write`, `ciel_map`;
nos outros modos, `read`, `ciel_map`, `ls`, `find`, `grep`.

## Verificações

- `make ciel-offline`, `make verify-cli`, `npm run check` e
  `node scripts/ciel-smoke.mjs` passaram. O RPC rejeitou `value: "approve"`;
  a recusa sobreviveu à retomada e a reabertura exigiu outra revisão.
- Testes específicos passaram para cache, colisões, prompt forçado, navegação,
  compactação, confiança, perguntas, tarefas, inventário Git e proteção de notas.
  Os 98 testes de MCP cobriram também a descoberta com uma única via disponível.
- `npm run investigate`: 14 sessões prescritas, sem erros, omissões ou
  evidências ausentes. `make test-web`: 24 testes de contrato, 50 da interface
  e integração HTTP/RPC aprovados.
- `tmux` com perfil descartável e provedor local: pergunta e tarefas em 80
  colunas, aprovação em 80 e 55, escrita conferida no disco e retomada em
  110 com a tarefa e a conversa restauradas.
- Catálogo e links verificados por `test/documentation.test.ts`. Referências:
  [composição](../docs/ciel.md#modos-e-contexto),
  [contratos](../contracts/README.md#governança-e-aprovações) e
  [exemplos RPC](../packages/coding-agent/docs/rpc-extension-ui.md).
