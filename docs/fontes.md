# Fontes de conhecimento do Ciel

**Escopo:** decisões, investigações e documentação técnica do checkout. **Coleção sugerida:** `ciel`. **Chave de fonte:** caminho relativo ao repositório. As sessões locais e o Recall não são pré-requisitos para operar o Ciel.

## Ordem de consulta

1. **Comportamento observado:** seguir a chamada no código atual e reproduzir com um teste, indicando versão, configuração, escopo e resultado. Um teste de contrato não demonstra a qualidade de respostas de um modelo real.
2. **Comportamento esperado:** [contratos](../contracts/README.md) e [segurança](../.github/SECURITY.md). Se o código divergir, registrar a diferença e o cenário. Não enfraquecer o contrato só para fazê-lo coincidir com um erro.
3. **Motivo e limites:** [decisões](decisoes/README.md) e [investigações](investigacoes/README.md). Distinguir o que foi adotado da alternativa examinada. Uma explicação reconstruída não substitui uma decisão explícita.
4. **Uso e operação:** [guia](uso.md), [componentes](arquitetura/README.md), [testes](testes.md) e [pendências](roteiro.md). O guia explica como operar, não redefine formatos.
5. **Recuperação:** no Recall, localizar a fonte e a seção, conferir a revisão e reabrir o arquivo atual. Exemplo de busca: `Ciel Go readers manifest defaultTools`. Se faltar um trecho, procurar a fonte local; a ausência no índice não prova que a funcionalidade não existe.
6. **Histórico privado:** transcrições, digests e JSONL ajudam a reconstruir contexto. Verificar ancestralidade, escopo da exportação e data antes de atribuir autoria ou contar resultados. Ver [auditoria](auditoria-documental.md). Não interpretar um plano citado como entrega.

## Preparação para indexação

Na coleção do projeto, manter nomes estáveis como `docs/decisoes/003-leitores-go.md`. Usar título descritivo e seções curtas com nomes reais de símbolos, estado, motivo, dependências, teste e limite. Citar caminho e seção em vez de depender do ID numérico do trecho. Ao atualizar, revisar o conteúdo antes de substituir o documento de mesmo nome; confirmar a recuperação por fonte e seção. Não indexar uma cópia por sessão.

Candidatos: índices e notas técnicas em `docs/arquitetura/`, `docs/decisoes/`, `docs/investigacoes/`, além dos guias públicos revisados. A [auditoria](auditoria-documental.md) contém referências locais, não anexos. O registro histórico do Recall `auditoria-arquitetural-ciel-2026-12-20-60b87c65.md`, seção “Desvios e prioridades verificáveis”, é anterior ao checkout auditado. Conferir o diretório de sessões em `scripts/session-transcripts.ts` antes de interpretar um lote vazio.

## Revisão antes de publicar

- Excluir chaves, prompts privados, textos de sessões, identificadores pessoais, caminhos absolutos locais, arquivos de perfil, bases SQLite, payloads e HTML completo. Trocar dados reais por exemplos sintéticos.
- Conferir também links, saídas de comandos e exemplos. Um bloco Base64 não é anonimização. Um índice de recuperação não é uma cópia de segurança.
- Ao mudar comportamento, revisar o guia e o teste junto com o contrato. Ao escolher outra arquitetura, relacionar o ADR sucessor. Atualizar o roteiro apenas para trabalho aprovado. Registrar assuntos de outros repositórios no projeto responsável.
- Indexação é operação separada. Esta atualização não envia arquivos ao Recall nem solicita geração de conteúdo por modelo.
