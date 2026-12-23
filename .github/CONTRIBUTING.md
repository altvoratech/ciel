# Contribuir com o Ciel

Use [altvoratech/ciel](https://github.com/altvoratech/ciel) para issues e
pull requests. O repositório do Pi é a [fonte de sincronização](../docs/ciel.md).
Leia o [roadmap](../docs/roteiro.md) e as [regras de desenvolvimento](../AGENTS.md) antes
de alterar o comportamento compartilhado entre clientes.

## Relatar um problema

Escolha o modelo de issue adequado. Descreva o que esperava, o que aconteceu,
a versão ou commit e os passos mínimos para reproduzir. Para vulnerabilidades,
consulte a [política de segurança](SECURITY.md).

Abra uma issue antes do primeiro PR para combinar o escopo.

## Enviar uma mudança

1. Prepare o ambiente conforme o [README](../README.md). Trabalhe em uma branch
   do fork e limite a mudança ao problema descrito.
2. Escreva um teste que reproduza a falha ou demonstre o comportamento novo.
   Use perfis temporários e provedores simulados nos testes do Ciel.
3. Na raiz, `npm ci --ignore-scripts` e `npm run build` preparam a CLI e os
   catálogos; `npm run build:offline` reutiliza os dados locais. Rode `npm run verify:cli`
   e `./test.sh` com `rg` e `fd` no PATH. Para a web, instale separadamente com
   `npm --prefix web ci --ignore-scripts` e rode `npm run test:web`.
   Veja o [guia de testes](../docs/testes.md) para os pré-requisitos.
4. Atualize no mesmo commit o documento ligado ao código alterado. Os hooks do Git
   e o CI [conferem isso](../docs/testes.md#guardião-de-documentação). Se nada muda
   para quem lê, acrescente `Docs-Impact: none - <motivo>` à mensagem do commit.
5. Descreva o impacto, os testes executados e como conferir o resultado.
   Revise todo o código enviado, inclusive o que foi gerado por agentes.

Os mantenedores registram as mudanças do fork no [changelog](../CHANGELOG.md).
Os históricos dos pacotes ficam em `packages/*/CHANGELOG.md`.
