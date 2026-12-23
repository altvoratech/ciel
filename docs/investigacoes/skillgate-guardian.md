# SkillGate e Guardian: o que conta como prova?

**Estado:** referência histórica externa e proposta não adotada. Fonte: 008, linhas 4950–5496 do [inventário](../auditoria-documental.md). A investigação examinou o SkillGate 1.8.1 no Claude Code, não uma extensão instalada pelo Ciel.

## O caso que motivou a comparação

Uma tentativa via Bash envolvendo um componente de interface foi bloqueada; após a chamada da skill exigida houve liberação. Em outro caso, buscar texto sobre o próprio mecanismo correspondeu à regra de sabotagem. Detectar o nome de um caminho numa consulta não prova intenção de alterar esse caminho. Antes de reutilizar uma regra, distinguir operação, alvo e efeito.

No desenho estudado, o hook anterior à ferramenta decidia; o posterior aceitava a chamada da skill ou a leitura de seu arquivo como evidência. O estado por sessão guardava tentativas, provas e violações. O encerramento agregava métricas, não um estado completo para retomada. Invalidação por idade, usos, compactação ou auditoria dependia da configuração. Após cinco bloqueios a sexta tentativa podia registrar `BREACH` e passar. Não tratar isso como barreira de segurança. A limpeza de órfãos acima de 48 h apresentou risco de atingir regras e registros; não houve demonstração de perda real.

## O que existe no Ciel

A [busca de skills](../../packages/coding-agent/src/core/tools/ciel-skills.ts) orienta descoberta. O [Guardian](../../packages/coding-agent/src/core/governance/guardian.ts) mantém sinais em memória; o [modo](../../packages/coding-agent/src/core/session/modes/ciel-mode.ts) os integra ao contexto. Uma negativa real chega pelo resultado da ferramenta, conforme a [governança](../arquitetura/governanca.md). Não há aqui um contrato que obrigue a leitura de uma skill por arquivo.

## Hipótese para reabrir

Uma obrigação poderia nascer **exigida**, tornar-se **satisfeita** com evidência identificável, ser **invalidada** por mudança relevante ou registrar **violação**. A sessão gravaria eventos estruturados e reconstruiria o estado pelos ancestrais. O Guardian orientaria e a política decidiria. Uma resposta dizendo “li” não seria prova. Nem a leitura garante compreensão.

Antes de aprovar, comparar numa amostra controlada: consulta inocente, escrita sem prova, leitura válida, troca de ramo, compactação e retomada. Medir falsos positivos e voltas improdutivas. Não importar a liberação automática por insistência. Ver [decisão 007](../decisoes/007-guardian-e-politica.md).
