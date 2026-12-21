# Ciel — reduzir a base do Pi e avançar na fase 7

17/12/2026 · `altvoratech/ciel` · base `228910355` mais alterações locais.
Continuação do [plano de arquitetura híbrida](ciel-arquitetura-hibrida.md). O [roteiro ativo](../docs/roteiro.md#roteiro-híbrido) registra as fases 0–6, a resolução de módulos Rust e a avaliação das investigações na fase 7.

**Resultado em 17/12/2026:** A–C concluídas e D validada offline. A [comparação em cópia limpa](../docs/testes.md#base-reduzida) e as [14 investigações](../docs/testes.md#ensaio-da-fase-7) estão documentadas. Falta medir a escolha autônoma com modelo e orçamento de avaliação.

## 1. O que a sessão demonstrou

Fonte local: exportação HTML `01a2863d-5cce-71e4-9f78-1ea3c180deb9`, ramo até `43868d0d`. Dados extraídos do JSON embutido. Duas mensagens do usuário, cinco respostas do provedor e seis resultados de ferramentas. Modelo `anthropic/claude-opus-5-5`, esforço `medium`, Build.

| Medida | Pedido “analise o projeto ciel” | Sessão com a saudação |
| --- | ---: | ---: |
| Pedidos ao modelo | 4 | 5 |
| Entrada / saída | 10 / 2.734 | 14 / 2.750 |
| Cache lido / escrito | 87.531 / 17.675 | 87.531 / 32.611 |
| Custo estimado em USD | 0,1606 | 0,2356 |

O segundo turno levou 32,763 s. A saudação inicial já havia escrito 14.936 tokens em cache. Os valores são somas por pedido, com reutilização de contexto; `totalFromProvider=false`. Não extrapolar para uma sessão nova.

- `2ceb3345` → `ciel_map overview` (894 ms), leitura de `docs/ciel.md` e Bash. `38019fcd` → leitura de `TODO.md` e Bash. `b23f9943` → Bash para verificações. Seis chamadas sem erro. Entre as 12 ferramentas disponíveis estava `ciel_delegate`, sem chamadas. A sessão valida uma escolha espontânea do mapa, não o desempenho relativo nem a delegação real.
- A resposta acertou a arquitetura geral e o trabalho local pendente. Generalizou o ciclo de vida: `ciel-bash-view` é breve; mapa, política e executor podem permanecer ativos. As duas leituras somaram 32.800 dos 37.240 caracteres de resultados. As instruções do projeto ocuparam cerca de 21,2 mil dos 28,6 mil caracteres do prompt de sistema exportado. Priorizar um guia curto e retirar regras obsoletas do contexto.
- Em `bb9b030c`, os códigos registrados em `details.rows` foram `[0,0]` para cada pipeline de `npm run check` e `go vet ./...`. As verificações passaram, mas `tail` contrariou a instrução do checkout para `check`; `$?` sozinho poderia indicar só o resultado do filtro. O próprio `check` usa Biome com `--write`. Para uma análise, começar por inspeção sem escrita e separar verificação atual de resultados históricos.
- `overview` contou 9.276 arquivos, dos quais 5.188 em `apps/`. O índice Git atual conta 9.470, dos quais 5.364 em `apps/` e 1.699 em Chord, Durable e Evals. São inventários diferentes. Os 7.063 arquivos candidatos representam 74,6% dos caminhos rastreados, não uma previsão de redução em bytes, tokens ou segundos.

## 2. Fronteira do Ciel

| Destino | Componentes | Motivo |
| --- | --- | --- |
| Manter | `packages/{coding-agent,agent,ai,tui,codemode,mcp,schema,telemetry}` | Grafo da CLI e SDK. `agent` usa AI e Schema; AI usa Schema e Telemetry; MCP usa Schema. Preservar imports `@earendil-works/*` e manifestos `pi`. |
| Reduzir | `packages/env` | Manter `daemon/`, protocolo, build, versão, avisos e o suporte mínimo para testar a comunicação local. O cliente Go atende o Ciel. |
| Manter | `cmd/ciel*`, serviços Go, `web/`, exportação HTML e digest | São do Ciel. Webchat pausado, servidor opcional e autenticação local pendente. A CLI deve funcionar sem HTTP e sem instalar `web/`. |
| Retirar primeiro | `apps/{p2,p2-mac,p4,p4-mac,p4-windows}` | Aplicativos do Pi sem consumidor na CLI ou no webchat do Ciel. |
| Retirar após migração | `packages/{durable,chord,evals}` e cliente remoto Env | Há dependências de teste e uma adaptação do laboratório de avaliações do fork. Ver etapas B e C. |
| Retirar após conferir referências | `internal/{agent,provider,subagent,tui}` | Só contêm `doc.go`. Transferir as decisões para `docs/ciel.md`. Preservar `internal/session/state.go` e os consumidores RPC e servidor. |

Preservar `AgentSession` como única escritora do JSONL, provedores, OAuth, extensões, modos, políticas, MCP, CodeMode, terminal, RPC, mapa, memória, métricas e digest. Node segue padrão; `CIEL_EXECUTOR` e delegação continuam opcionais. Sem distribuição nem nova infraestrutura de execução.

## 3. Ordem de implementação

### A. Fixar a referência e atualizar a entrada da documentação

- [x] Reproduzir o checkout com alterações locais e arquivos novos em diretório temporário. Preservar a exclusão já preparada, `plan/`, sessões e exportações pessoais. Excluir materiais privados dos ensaios.
- [x] Medir arquivos, lockfile, dependências, artefatos, instalação, build, verificações, mapa frio e quente, RSS e contexto inicial. Registrar a referência dos contratos antes da migração.
- [x] Colocar a sequência de uso e as responsabilidades no topo de `README.md` e `docs/ciel.md`. Destacar a prioridade atual em `TODO.md`, mantendo o histórico.
- [x] Alinhar `TESTING.md`, `CONTRIBUTING.md` e `AGENTS.md` com a instalação mínima, os catálogos locais e as verificações separadas da CLI e da web.

**Aceite:** um leitor localiza arquitetura, dependências, comandos e próxima tarefa sem percorrer o histórico completo. O roteiro ativo é `TODO.md`; o plano anterior permanece como registro.

### B. Desacoplar os contratos de Env

Antes do corte, `scripts/ciel-read-contract.mjs` importava `packages/env/dist/index.js`, ausente no build reduzido. As suítes dependiam de Chord e Durable.

- [x] Preservar `packages/env/daemon/target/debug/pi-env`, build, protocolo, `Cargo.lock`, toolchain, versão do manifesto privado e `readText`.
- [x] Carregar o suporte de teste em TypeScript diretamente do fonte e aceitar `PI_ENV_DAEMON`. Comparar Node, bytes brutos e adaptador Go/Rust.
- [x] Mapear os casos das quatro suítes para os [contratos locais](../contracts/README.md#correspondência-dos-testes-locais-de-env), incluindo monitoramento, saídas parciais, cancelamento e perda de conexão.
- [x] Verificar os 86 testes anteriores e 53 da migração antes de retirar o cliente remoto e SSH. Ampliar a cobertura local para 59 testes.

**Aceite:** em árvore temporária sem `packages/env/dist`, `make ciel` seguido de `make test-contract` passa, incluindo os 15 casos de texto, imagem, erros e cancelamento. Nenhuma capacidade local perde cobertura silenciosamente.

### C. Retirar os projetos e ajustar o grafo

- [x] Migrar os seis cenários do [laboratório CodeMode/MCP](../packages/coding-agent/lab/) e validar repetição e avaliação com o lançador do Ciel.
- [x] Retirar `apps/{p2,p2-mac,p4,p4-mac,p4-windows}`, `packages/{durable,chord,evals}` e as quatro reservas `internal/{agent,provider,subagent,tui}`.
- [x] Unificar os builds para oito pacotes e manter Env privado. Preservar `with-deps` e `custom-provider-anthropic`; `gondolin` é independente.
- [x] Ajustar TypeScript, Vitest, Biome, verificações de imports e navegador, scripts de teste, hooks, Makefile e CI Linux.
- [x] Retirar Nix, scripts e workflows exclusivos de distribuição, prévias e publicação. Manter catálogos locais, licenças, avisos e recursos do visualizador.
- [x] Regenerar e revisar o lockfile: 323 entradas, onze links internos locais (nove pacotes e dois exemplos). Conferir o install-lock e a instalação limpa sem pacotes removidos.
- [x] Documentar a [sincronização seletiva](../docs/ciel.md#sincronizar-com-o-pi), o corte e os testes.

**Aceite:** `npm ci --ignore-scripts` e os comandos da seção 4 funcionam sem artefatos antigos. Nenhum import, alias, job ativo, hook, alvo ou lockfile exige os projetos retirados. Registrar a economia observada com o mesmo procedimento de A.

### D. Fase 7 — investigação verificável com menos contexto

**Problema observado:** para explicar o projeto, o modelo leu dois documentos extensos, não examinou os manifestos nem o contrato de Env e agrupou verificações com filtros que poderiam mascarar falhas.

- [x] Reproduzir o pedido original e o guiado separadamente. Conferir manifesto, Makefile, SDK, estado Go, daemon, escrita JSONL, duração dos processos e verificações declaradas.
- [x] Preparar `--live` com perfil temporário, modelo, esforço, prazo e limiar de custo. Validar a parada com provedor local.
- [x] Alternar mapa e busca direta sem Bash: `State`, consumidores de `ciel-mode.ts`, SDK → modo e `main.rs` → `text.rs`. Registrar evidências, omissões, fontes, tempo, chamadas, erros e uso.
- [x] Comparar investigação solo e duas tarefas delegadas. Conferir `parentCall`, respostas, consumo, retomada e encerramento.
- [x] Conferir o caso `grep` → `tail` com códigos `[0, 1, 0]` no [teste de Bash](../packages/coding-agent/test/bash-view.test.ts) e rejeitar atribuição de testes não executados no avaliador. A falha de orientação não se repetiu no roteiro sem shell; reavaliar se voltar a ocorrer.
- [ ] Medir escolhas autônomas e revisar as respostas com provedor real em perfil de avaliação.

**Aceite:** reduzir o contexto lido mantendo as evidências corretas e sem atribuir sucesso a verificações não realizadas. Registrar amostras e limitações em `TESTING.md`. Sem perfil de avaliação real, entregar o ensaio offline e manter a comparação real pendente. Só ajustar padrões com ganho reproduzível.

## 4. Verificação final

**Concluída em Linux.** [Resultados por suíte](../docs/testes.md#cobertura-e-resultados) e [correspondência dos contratos de Env](../contracts/README.md#correspondência-dos-testes-locais-de-env). Para reproduzir:

1. Em cópia limpa com as mudanças propostas e sem `node_modules` ou `dist/` antigos: `npm ci --ignore-scripts`, `make ciel`, `make ciel-offline`, `make check` (inclui `npm run check` com saída completa), `git diff --check`. Verificar também a rota de build npm documentada.
2. `make test-race`, `make test-rust`, `make test-contract`, `make test-integration`, `node scripts/ciel-smoke.mjs`, `node scripts/ciel-investigation.mjs` e `./test.sh` conforme os pré-requisitos locais. Executar testes específicos alterados, incluindo os de scripts. Conferir que a ausência de dependências não pulou testes obrigatórios.
3. Demonstrar terminal, impressão, RPC, modo, aprovação, cancelamento, continuação, `/export`, `/digest`, consulta do mapa e delegação com perfis temporários. Validar a CLI antes de instalar `web/`. Depois, `npm --prefix web ci --ignore-scripts` e `make test-web` para conferir o cliente preservado.
4. Comparar com a referência, revisar links, registrar resultados e pendências no roteiro e listar os caminhos efetivamente retirados. Manter o histórico Git e as alterações locais do usuário.
