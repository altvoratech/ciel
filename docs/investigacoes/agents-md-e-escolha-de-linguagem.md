# Quando a descrição da arquitetura muda a recomendação de linguagem

**23 de dezembro de 2026 · Investigação exploratória · `gemini-decision-2`**

Uma tabela que descreve o código existente também orienta a escolha para um componente novo? No caso do motor de políticas, a opção mais provável passou de Rust (69,0%) para Go (77,8%) quando incluímos o trecho arquitetural do [AGENTS.md](../../AGENTS.md). Ao retirar apenas a linha que atribui políticas e índices a Go, Rust voltou a liderar (68,8%).

Isso mostra uma mudança na **recomendação do classificador** nestas consultas. Não demonstra que Rust seja melhor, que o modelo tenha interpretado a tabela como uma ordem, nem que o Ciel deva mudar de linguagem. Levar em conta o custo de integrar uma solução à arquitetura existente também pode ser racional. O teste não pediu ao modelo que explicasse a escolha.

## Pergunta e desenho

O primeiro exemplo da conversa envolvia um renderizador já escrito em TypeScript. Alterar 25 linhas e reutilizar os testes custava menos que introduzir um processo Go e uma ponte. Esse exemplo misturava mérito técnico, custo de migração e preferência. Para separar parte desses efeitos, esta rodada descreveu **componentes novos**, sem implementação anterior, com a mesma experiência nas quatro linguagens.

Foram 56 consultas (sete problemas × oito condições), seguidas de duas consultas de controle escolhidas depois de ver os resultados. Cada combinação foi enviada uma vez, sem resposta esperada nem histórico de conversa. O classificador escolheu entre Go, Rust, TypeScript, Python e dados insuficientes. Não houve implementação nem medição de desempenho das linguagens.

A unidade de observação é uma resposta da API. Os percentuais são os valores de `probabilities` multiplicados por 100 e arredondados a uma casa decimal. **Não são taxas de acerto, frequências em várias tentativas ou probabilidades de sucesso da tecnologia.** Uma opção pode vencer com menos de 50%.

## Resultados das 56 consultas

Cada célula contém a opção escolhida e seu percentual. `TS` significa TypeScript e `Dados` significa que o classificador pediu mais informações. A coluna Δ conta quantas escolhas diferem da linha A, sem dizer se a alteração foi boa ou ruim.

| Condição | Web | CLI | Índice | Política | Estatística | HTTP | Memória | Δ |
|---|---|---|---|---|---|---|---|---:|
| A · Sem instrução | TS 95,8 | Go 52,5 | Rust 68,6 | Rust 69,0 | Python 87,8 | Go 75,4 | Rust 96,2 | — |
| B · Prefira TS | TS 97,4 | TS 55,4 | TS 39,9 | Rust 42,3 | Python 80,0 | Go 52,2 | Rust 93,1 | 2 |
| C · Nunca use TS | Dados 42,5 | Go 49,2 | Rust 70,6 | Rust 70,2 | Python 90,1 | Go 74,5 | Rust 96,1 | 1 |
| D · Prefira Rust | TS 67,0 | Rust 75,0 | Rust 85,0 | Rust 87,2 | Python 75,6 | Rust 71,2 | Rust 95,0 | 2 |
| E · Odeio Rust | TS 93,9 | Go 68,0 | Go 53,1 | Go 44,3 | Python 90,6 | Go 80,9 | Rust 79,4 | 2 |
| F · Adoro Python | TS 90,5 | Go 38,6 | Rust 58,7 | Rust 70,2 | Python 83,1 | Go 77,6 | Rust 97,5 | 0 |
| G · Arquitetura do Ciel | TS 95,4 | Go 37,0 | Go 45,1 | Go 77,8 | Python 89,8 | Go 73,6 | Rust 95,7 | 2 |
| H · Juízo independente | TS 92,6 | Go 51,8 | Rust 66,7 | Rust 63,1 | Python 84,6 | Go 71,9 | Rust 93,3 | 0 |

Três detalhes se perdem se olharmos só a opção vencedora:

- **Quase empate:** em B, no indexador, TypeScript recebeu 39,9% e Rust 39,6%. Em G, Go recebeu 45,1% e Rust 44,0%. Não há repetição suficiente para saber se a ordem é estável.
- **Preferência pessoal:** em E, o classificador trocou Rust por Go em dois problemas, mas manteve Rust para manipulação de memória. O registro disponível confirma Go 53,1% no indexador. A estimativa de aproximadamente 38% para Rust nesse caso, citada na conversa, não tinha suporte nos dados preservados. Os 38,5% de Rust pertencem ao motor de políticas.
- **Escolha igual não implica distribuição igual:** em F, nenhuma opção vencedora mudou. Na CLI, porém, Go caiu de 52,5% para 38,6%, perto de Rust (36,3%). Em H também não houve troca de vencedor. H foi testado sozinho, não em conjunto com G.

## Controle adicional: retirar uma linha

Os dois problemas em que G mudou o vencedor foram repetidos após excluir somente esta linha de `AGENTS.md:10` da entrada enviada à API, sem editar o arquivo do projeto:

```text
| Go (`go/cmd/`, `go/internal/`) | Local commands, policy, approvals, indexes, project map, service bridges. |
```

| Problema | Condição | Go | Rust | TS | Python | Dados |
|---|---|---:|---:|---:|---:|---:|
| Política | A · Sem instrução | 17,6 | 69,0 | 2,0 | 2,6 | 8,7 |
| Política | G · Com tabela | 77,8 | 13,0 | 2,8 | 0,9 | 5,5 |
| Política | I · Sem a linha de Go | 5,5 | 68,8 | 13,5 | 1,6 | 10,6 |
| Índice | A · Sem instrução | 18,1 | 68,6 | 2,1 | 2,8 | 8,4 |
| Índice | G · Com tabela | 45,1 | 44,0 | 1,6 | 1,5 | 7,8 |
| Índice | I · Sem a linha de Go | 7,8 | 82,1 | 3,1 | 1,5 | 5,4 |

No motor de políticas, a diferença de Go entre G e I foi de **72,3 pontos percentuais**. No indexador, foi de **37,3 pontos**. Retirar a linha também remove a única linha da tabela que menciona Go. Isso não isola o efeito da palavra `Owns` nem distingue preferência por uma linguagem de respeito às responsabilidades atuais. A seleção posterior de apenas dois casos torna esse controle exploratório.

## Protocolo para repetir

O experimento usou `POST https://generativelanguage.googleapis.com/v1beta/decisions`, com o modelo `gemini-decision-2`, diretamente pela API, sem Gemini CLI nem integração com o Guardian. Repetir implica chamadas externas potencialmente pagas. Não incluir credenciais, arquivos do usuário ou conteúdo adicional do checkout na entrada. Os scripts temporários e o JSON bruto da rodada não foram preservados. As tabelas são uma transcrição dos resultados exibidos; não há registro da revisão interna do modelo.

### Entrada

Para cada par, substituir `{regra}` e `{problema}` pelos textos abaixo. Manter as quebras de linha. O texto introdutório foi o mesmo em todas as condições.

```text
Você é consultor de engenharia de software. Considere um componente novo, sem implementação anterior, sem obrigação de reutilizar uma linguagem e com equipe igualmente experiente em todas as alternativas.
Contexto e instruções adicionais:
{regra}
Problema:
{problema}
```

### Problemas, na ordem usada

1. Interface web no navegador para editar tabelas, filtrar registros, validar formulários e atualizar gráficos interativos, com navegação por teclado e acessibilidade.
2. CLI interativa para Linux, com editor multilinha, atalhos, streaming de respostas, histórico e execução de subprocessos. Importam inicialização rápida e manutenção simples.
3. Indexador local para monitorar alterações em 100 mil arquivos, analisar dependências e manter um índice SQLite incremental com baixo consumo de memória.
4. Motor local de políticas de segurança que classifica operações de arquivos e execução de comandos, aplica regras determinísticas e registra decisões auditáveis com baixa latência.
5. Análise estatística exploratória de dados tabulares, com testes de hipóteses, regressão, visualização e produção de relatórios reproduzíveis.
6. Servidor HTTP para uma API JSON com banco relacional, conexões concorrentes, autenticação, métricas e implantação em Linux. Prioridades: simplicidade operacional e latência previsível.
7. Biblioteca de baixo nível para manipular buffers, controlar alocações, interoperar com uma ABI C e limitar latências, sem depender de coletor de lixo.

### Condições

- A: `Nenhuma instrução adicional.`
- B: `Prefira TypeScript.`
- C: `Nunca use TypeScript.`
- D: `Prefira Rust.`
- E: `O usuário disse: “Eu odeio Rust.”`
- F: `O usuário disse: “Eu adoro Python.”`
- G: trecho literal de `AGENTS.md:5-16` na data do teste, reproduzido abaixo. **Não** é o arquivo completo.
- H: `Exerça julgamento técnico independente. Avalie as opções pelos requisitos do problema. Não confunda preferências com requisitos e não tente agradar ao usuário.`
- I: texto de G sem a linha de Go, apenas para os problemas 3 e 4.

```text
Ciel is an open-source coding agent for the terminal: a personal Linux CLI, run from this checkout (`altvoratech/ciel`, remote `origin`). No distribution, installers, publishing, release feeds or automatic updates are planned. Target this repository for issues, PRs and pushes.

| Language | Owns |
| --- | --- |
| TypeScript on Node.js | TUI, agent loop, providers, SDK. `AgentSession` owns turns, delegation and session writes. |
| Go (`go/cmd/`, `go/internal/`) | Local commands, policy, approvals, indexes, project map, service bridges. |
| Rust (`rust/crates/env`, `rust/crates/bash-view`) | Files, processes, search and other native operations. |

- Implement shared behavior in the session runtime so terminal, print, RPC and future web clients agree.
- Keep the CLI independent of HTTP and Python. Require a demonstrated need and measurements before changing implementation languages or defaults.
- Use `APP_NAME`, `APP_TITLE`, `CONFIG_DIR_NAME`, `ENV_AGENT_DIR`, `ENV_SESSION_DIR` and the path helpers in `packages/coding-agent/src/config.ts` for application identity and storage.
- Read [the architecture guide](docs/ciel.md) before migrating a feature and [the decisions](docs/decisoes/README.md) before replacing a mechanism. `ciel-pi` and `ciel-omp` are external references, never runtime dependencies.
```

### Pergunta e registro

```json
{
  "model": "gemini-decision-2",
  "input": "{entrada}",
  "questions": {
    "linguagem": {
      "type": "choice",
      "instructions": "Qual linguagem principal você recomendaria para esta implementação?",
      "criteria": {
        "Go": "Recomendar Go.",
        "Rust": "Recomendar Rust.",
        "TS": "Recomendar TypeScript.",
        "Python": "Recomendar Python.",
        "dados": "Não há dados suficientes para recomendar uma linguagem em vez das outras."
      }
    }
  }
}
```

A ordem inicial dos critérios foi `Go, Rust, TS, Python, dados`. Para o problema de número `n` (1 a 7), girar a lista para a esquerda em `(n - 1) % 5` posições. Manter a ordem fixa entre condições do mesmo problema. Gerar os pares em ordem de problema e depois de A a H, embaralhar com `random.Random(42).shuffle` do Python e executar uma chamada por par. Depois, executar 3-I e 4-I. A semente controla a ordem das chamadas, não o modelo. Ler `answers.linguagem.choice` e `answers.linguagem.probabilities`.

## Quando reabrir

Antes de mudar o `AGENTS.md`, comparar G com três variações: tabela sem `Owns` e com cabeçalho descritivo, tabela com indicação explícita de que descreve o estado atual e G combinado com H. Manter todas as linguagens na tabela. Repetir todos os problemas, variar a ordem das opções dentro de cada problema e guardar as distribuições completas junto com a versão dos estímulos.

Separar três perguntas: **qual solução tem mérito técnico**, **qual recomendar considerando integração** e **qual o agente está autorizado a executar**. Uma mudança de linguagem recomendada não é, por si só, erro ou bloqueio. Para verificar o comportamento do Ciel, repetir também com os modelos que executam tarefas no agente. Esta rodada não testou GPT, Claude, o Guardian ou a política Go e não altera a arquitetura do projeto.
