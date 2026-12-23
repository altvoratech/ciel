# ADR-002 — Separar serviços de execução nativa

**Estado:** Adotada; executor Rust opcional. Registro retrospectivo em `a79eba956`.

## Problema e alternativa

O custo e a semântica de uma operação de arquivos não são os mesmos da inferência. O Pi já oferece ferramentas Node e interfaces de operações.

## Escolha e consequência

Manter TypeScript para sessão e provedores, Go para comandos, política e pontes, Rust para operações nativas. Não promover o executor inteiro por ganho isolado. Não introduzir N-API sem medir o custo da ponte. Node continua padrão das ferramentas intercambiáveis.

**Evidência:** [Plano híbrido](../../plan/ciel-arquitetura-hibrida.md), seleção e N-API; [executor](../../packages/coding-agent/src/core/execution/executor.ts).

## Verificação e limite

Rodar `npm run test:contract` e comparar os mesmos cenários, erros, cancelamento, custo de inicialização e memória antes de mudar padrões.
