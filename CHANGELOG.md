# Changelog do Ciel

Mudanças do fork desde o [Pi 1.10.0](https://github.com/earendil-works/pi/commit/026b82d03).
O Ciel é executado a partir do código-fonte. `ciel --version` ainda mostra a
versão do pacote interno, não uma versão publicada do fork.

## [Unreleased]

### Added

- CLI Go com `ciel state` para consultar uma sessão em memória e `ciel state
  --continue` para inspecionar a última conversa sem chamar o provedor.
- `ciel prompt` envia vários turnos pelo mesmo processo RPC, permite selecionar
  o modelo, retomar a conversa e emitir eventos JSONL com `--json`.
- Cancelamento com Ctrl+C e prazo por turno. Se o processo parar de responder,
  o cliente encerra a conexão sem reenviar a mensagem.
- `ciel-server` com `GET /healthz` em endereço local e encerramento controlado.
- Avaliador Go por sessão para terminal, impressão e RPC, inclusive sem extensões.
  Aprovações valem uma vez. Recusas acompanham o ramo e podem ser reabertas
  com `/ciel reabrir <id>`.
- [Verificação integrada](TESTING.md) com provedor simulado, testes de concorrência
  e falhas, cobertura Go e comparação da leitura TypeScript com o daemon Rust.
- [Fundação do fork](https://github.com/altvoratech/ciel/commit/3d0a68f3d081326c164abd6a34c57adc5e55d5d7):
  identidade Ciel, perfil `~/.ciel/agent/`, configuração `.ciel` por projeto
  e variáveis `CIEL_*`.
- Executor Go/Rust experimental por sessão, selecionável com `CIEL_EXECUTOR`.
  Recupera a conexão em uma nova operação sem repetir escritas.
- `/ciel mudancas` para consultar Git sem chamar o modelo e `secure_sudo`
  opcional com aprovação no terminal e autenticação local pelo sistema.
- `/ciel modo` para alternar entre Análise, Plan e Build e `/ciel instrucoes`
  para controlar perfis por família de modelo. As escolhas acompanham o ramo.
- `ciel_consulta` para combinar leituras em JavaScript e `ciel_skill_search`
  para localizar skills sem enviar o catálogo inteiro a cada pedido.
- `ciel history` e `ciel metrics` para consultar a árvore e o consumo por
  ramo em um índice SQLite reconstruível a partir das conversas.
- `ciel memory` para guardar notas locais por projeto e `ciel prompt --memory`
  para incluir uma nota selecionada na conversa.
- `ciel_map` em Análise, Plan e Build para consultar arquivos, símbolos,
  dependências, impacto e mudanças entre varreduras locais.
- Webchat React no `ciel-server`, com streaming HTTP/SSE, painel de execução,
  aprovações e retomada das conversas do terminal com modo e modelo por sessão.
- Terminal interativo com finalidade opcional por chamada, estado, duração,
  prévias do mapa e contagem de linhas lidas. O rodapé resume as ferramentas,
  erros e custo estimado do último pedido no ramo ativo.
- [Session Digest](docs/ciel.md#session-digest-export-para-revisão) experimental:
  `ciel digest` extrai pedidos e respostas finais de um export Markdown do
  OpenCode para revisão local, com referências às linhas de origem e sem LLM.

### Changed

- `make build` gera a entrada principal em `.artifacts/ciel`. Sem argumentos,
  ela abre a interface TypeScript. `--model`, `--continue` e `--resume` chegam
  ao terminal pelo mesmo executável.
- O Ciel usa um canal de atualização próprio e opcional. A integração Google AI
  Ultra requer um cliente OAuth registrado para o fork.
- Os lançadores de desenvolvimento `pi-test.*` passaram para `scripts/ciel-dev.*`.
  O laboratório de avaliações também pode usar um checkout externo do Pi.
- O Bash do modelo adota prazo padrão de 600 segundos, configurável por
  `CIEL_BASH_TIMEOUT_SECONDS`. O prazo explícito tem precedência.
- Ajustes de esforço e orçamento para Qwen 3.8, GLM e DeepSeek nos quatro
  provedores Qwen Token Plan.
- Prompt padrão inspirado no OMP, com inventário de ferramentas por pedido,
  orientações de investigação e instruções de edição e aprovação em Build.
- Análise e Plan ativam `ls`, `find` e `grep`. Antes, sem o shell, o agente
  ficava só com `read` e não conseguia listar pastas nem buscar no projeto.
