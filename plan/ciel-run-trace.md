# Ciel: trace de runs no runtime da sessão

Design aprovado e implementado em 2026-12-18. Referência externa: `~/Documentos/ciel-pi/src/trace/tracer.ts`, `src/trace/thinking.ts` e `src/obs/logs.ts` (apenas referência, nunca dependência).

## Intenção

Medir cada run com dados persistidos para comparar modelos e provedores: travamentos, lentidão da primeira resposta, retries e raciocínio longo. Hoje o Ciel só avisa travamento no terminal interativo (`modes/interactive/live-run.ts`) e só calcula métricas por pedido a partir das entradas da sessão (`core/diagnostics/request-metrics.ts`). O tempo de cada requisição ao provedor não fica registrado. O `flow-log` (`core/flow-log.ts`, `scripts/ciel-flow-log.ts`) era um log temporário de depuração e sai.

## Objetivos

- Por requisição ao provedor: número, turno, modelo, status HTTP, TTFB, duração, pedaços do stream, maior intervalo entre pedaços, `stopReason`, erro e métricas de raciocínio.
- Por run: duração, turnos, requisições, retries, erros, TTFB máximo e médio, maior intervalo, travamentos, ferramentas (diretas, filhas, com erro, mais longa) e raciocínio (total, maior bloco, autointerrupções, blocos que recontam o pedido).
- Sempre ligado, igual no terminal, no modo print e no RPC.
- Travamentos contados e gravados por requisição, com o mesmo limite do aviso ao vivo do `live-run`.

## Fora do escopo

- Abortar o run automaticamente quando trava (`CIEL_STALL_ABORT_MS` do `ciel-pi`).
- A dica de eficiência específica do Qwen (`ciel-eficiencia`).
- Gravar o conteúdo das mensagens no trace, exceto o payload completo quando pedido.

## Anti-objetivos

- Atrasar ou quebrar um run por falha de gravação do trace. O trace nunca lança.
- Inflar a sessão: o resumo por run é uma entrada; o detalhe fica fora da sessão.

## Abordagens consideradas

| Abordagem | Troca | Decisão |
|---|---|---|
| A. Sempre ligado: resumo oculto na sessão + detalhe em arquivo ao lado | Algumas linhas por run; dados disponíveis em qualquer comparação futura; Go (`internal/metrics`) e o digest já leem entradas da sessão | **Escolhida pelo usuário** |
| B. Sob demanda por variável de ambiente, como o `flow-log` | Nada é gravado sem pedir; sem dados quando se esquece de ligar | Rejeitada |
| Extensão (como no `ciel-pi`) | Não vê o núcleo e diverge entre clientes; contraria o `AGENTS.md` | Rejeitada |

## Desenho

- `core/diagnostics/run-trace.ts`: classe que acumula o estado do run e das requisições. Recebe os ganchos do provedor (`onPayload`, `onResponse`, `onProviderStreamEvent` em `core/sdk.ts`) e os eventos da sessão (`agent_start`, `turn_start`, `message_update`, `message_end`, `tool_execution_*`, `agent_end`).
- Métricas de raciocínio: função pura portada de `thinking.ts` (caracteres de raciocínio e texto, autointerrupções `wait|hmm|actually|hold on`, abertura que reconta o pedido).
- Fim do run: o `AgentSession` grava uma entrada personalizada oculta `ciel-run-trace` com o resumo.
- Detalhe: uma linha JSON por evento em `<arquivo da sessão sem .jsonl>.trace.ndjson` (`run_start`, `request_start`, `request_end`, `http_error`, `stall`, `tool`, `run_summary`). Sessões em memória não gravam detalhe.
- `CIEL_TRACE_PAYLOAD=1` grava também o payload completo de cada requisição em `<sessão>.payload.ndjson`.
- Travamento: um intervalo sem pedaços maior ou igual a `CIEL_STALL_WARN_MS` (padrão 45 s; `0` desliga) conta como travamento e grava `stall` quando o intervalo termina (próximo pedaço ou fim da requisição). Sem timer. O `live-run` continua mostrando o aviso ao vivo como hoje, com o mesmo limite. Ajuste feito no plano: o aviso ao vivo já funciona no terminal, e um timer só serviria para gravar o travamento antes de ele terminar.
- `/ciel trace`: mostra a requisição aberta e o resumo do último run.
- `npm run trace -- [--follow] [--run <id>] [sessão]`: lê o arquivo de detalhe e imprime uma linha por evento.
- Remover `core/flow-log.ts`, `scripts/ciel-flow-log.ts`, o script `dev:log` e as chamadas `flowLog` em `agent-session.ts` e `governance.ts`.

## Restrições

- Implementação na sessão (TypeScript), como pede o `AGENTS.md`. Sem extensão.
- Caminhos via `config.ts`/`SessionManager`, nunca `~/.pi` fixo.
- Testes com o harness e o provedor falso de `test/suite/`.
- Documentação no mesmo change: `README.md`, `docs/ciel.md`, `packages/coding-agent/CHANGELOG.md` em `[Unreleased]` e este arquivo.

## Decisões do plano

- O `AgentSession` cria o trace e envolve `agent.onPayload` e `agent.onResponse` no construtor, como já faz com `beforeToolCall`. Assim `sdk.ts` e o harness de testes ficam iguais.
- Pedaço do stream = evento `message_update` do assistente. Funciona com todo provedor e com o provedor falso; `onProviderStreamEvent` não é usado.
- Retry interno do provedor: um novo `onPayload` com requisição aberta fecha a anterior como `superseded`.
- Um retry automático da sessão (`agent_end` com `willRetry`) começa outro run; o resumo marca `willRetry`, e o run seguinte guarda `sessionRetries`.
- Retries HTTP do provedor (429/5xx) chegam só pelo status no `onResponse` e contam como `httpRetries` da requisição (ajuste da revisão final).
- O aquecimento de cache recebe só os ganchos de extensão em `sdk.ts`, para não criar requisições falsas no trace (ajuste da revisão final).

Plano de implementação: [ciel-run-trace-implementacao.md](ciel-run-trace-implementacao.md).
