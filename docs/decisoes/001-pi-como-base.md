# ADR-001 — Pi como base permanente

**Estado:** Adotada. Registro retrospectivo em `a79eba956`.

## Problema e alternativa

Divergir o ciclo por cliente exigiria repetir correções em provedores, filas e TUI. O Pi já integra esses componentes.

## Escolha e consequência

Estender o runtime do checkout e concentrar o comportamento em AgentSession. Não reimplementar o motor em Go nem depender em produção de forks usados para comparação. A integração nativa ainda admite extensões opcionais.

**Evidência:** [Roteiro híbrido](../../plan/ciel-arquitetura-hibrida.md), primeiros marcos; [runtime](../arquitetura/runtime-pi.md).

## Verificação e limite

Rodar os mesmos pedidos locais em impressão e RPC no smoke. Revisar conflitos de sincronização com o upstream; uma diferença estética não justifica outro motor.
