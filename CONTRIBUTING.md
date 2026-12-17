# Contribuir com o Ciel

Use [altvoratech/ciel](https://github.com/altvoratech/ciel) para issues e
pull requests. O repositório do Pi é a [fonte de sincronização](docs/ciel.md).
Leia o [roadmap](TODO.md) e as [regras de desenvolvimento](AGENTS.md) antes
de alterar o comportamento compartilhado entre clientes.

## Relatar um problema

Escolha o modelo de issue adequado. Descreva o que esperava, o que aconteceu,
a versão ou commit e os passos mínimos para reproduzir. Para vulnerabilidades,
consulte [SECURITY.md](SECURITY.md).

Os fluxos de triagem herdados podem fechar automaticamente issues e PRs de
novos colaboradores. Abra uma issue antes do primeiro PR. A aprovação de um
mantenedor com `lgtmi` libera novas issues; `lgtm` libera também os PRs.
O comando deve aparecer no início ou no fim da resposta do mantenedor.

## Enviar uma mudança

1. Prepare o ambiente conforme o [README](README.md). Trabalhe em uma branch
   do fork e limite a mudança ao problema descrito.
2. Escreva um teste que reproduza a falha ou demonstre o comportamento novo.
   Use perfis temporários e provedores simulados nos testes do Ciel.
3. Na raiz, `npm ci --ignore-scripts` e `make ciel` preparam a CLI e os
   catálogos; `make ciel-offline` reutiliza os dados locais. Rode `make verify-cli`
   e `./test.sh` com `rg` e `fd` no PATH. Para a web, instale separadamente com
   `npm --prefix web ci --ignore-scripts` e rode `make test-web`.
   Veja [TESTING.md](TESTING.md) para os pré-requisitos.
4. Descreva o impacto, os testes executados e como conferir o resultado.
   Revise todo o código enviado, inclusive o que foi gerado por agentes.

Os mantenedores registram as mudanças do fork no [changelog](CHANGELOG.md).
Os históricos dos pacotes ficam em `packages/*/CHANGELOG.md`.
