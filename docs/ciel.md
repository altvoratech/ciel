# Arquitetura e evolução do Ciel

O Ciel parte do Pi 1.10.0, revisão `026b82d03`. O número apresentado pela CLI
ainda acompanha a versão dos pacotes internos. A distribuição atual é o
checkout compilado. Os instaladores e pacotes publicados pelo Pi instalam o Pi.

## Caminho de execução

`packages/coding-agent/src/cli.ts` inicializa o processo e chama `main.ts`.
`config.ts` lê `piConfig` do manifesto e resolve caminhos no momento do uso,
inclusive depois de `--agent-dir`. `ModelRuntime` registra provedores e resolve
credenciais. `AgentSession` reúne ferramentas, mensagens, eventos e persistência
para o terminal, o modo de impressão e o RPC.

Os pacotes `packages/ai`, `packages/agent` e `packages/tui` são compilados
localmente. Os nomes `@earendil-works/*` evitam alterar o grafo de imports
durante a migração. O nome npm interno também é o de um pacote publicado pelo
Pi. Por isso, o Ciel bloqueia a atualização automática via npm desse pacote.

O canal de versões é opcional. `CIEL_VERSION_URL` aponta para um manifesto
confiável com `version` e, opcionalmente, `packageName` e `note`.
`CIEL_SKIP_VERSION_CHECK=1` desativa consultas automáticas. Para executar uma
atualização personalizada, configure também `CIEL_SELF_UPDATE_COMMAND` ou
`selfUpdateCommand` no perfil global. O catálogo remoto de modelos e o
visualizador de `/share` ainda usam serviços do Pi por padrão; são distintos
do canal de distribuição do executável.

## Fases

1. **Fundação:** CLI `ciel`, perfil `.ciel`, identidade de rede, OAuth próprio,
   isolamento do atualizador e teste local da CLI compilada.
2. **Governança:** migrar as decisões de política e aprovação do `ciel-pi`
   para `AgentSession._beforeToolCall()`. Verificar que uma negativa impede
   a execução em todos os modos.
3. **Modos:** aplicar os mesmos modos e permissões em cada cliente.
4. **Instruções, skills e modelos:** comparar as correções de Qwen com as já
   presentes no Pi antes de portar as diferenças.
5. **Observabilidade e terminal:** apresentar eventos, decisões e estado da sessão.
6. **Webchat:** adaptar o React do `ciel-omp` ao runtime Node.js local. No
   adaptador HTTP/SSE, adiar `tool_start` até a aprovação: o runtime atual emite
   `tool_execution_start` antes de `beforeToolCall`.
7. **Distribuição:** definir nome público, versão, artefatos e canal de atualização
   próprios e validar a instalação em uma máquina limpa.

Os repositórios `ciel-pi` e `ciel-omp` são referências externas. Nenhum dos dois
é necessário para compilar ou executar este checkout.

## Sincronizar com o Pi

`origin` aponta para `altvoratech/ciel`. Em um clone novo, configure uma vez
`git remote add upstream https://github.com/earendil-works/pi.git`.
Com o trabalho local já salvo, integre em um branch dedicado:

```sh
git fetch upstream
git switch -c sync/pi
git log --oneline HEAD..upstream/main
git merge --no-commit upstream/main
```

Revise mudanças em `piConfig`, `bin`, perfis, OAuth, atualizações e ordem dos
eventos. Confira os dois lockfiles após mudanças no manifesto. Execute
`npm ci --ignore-scripts`, `npm run build`, `npm run check`,
`node scripts/ciel-smoke.mjs` e os testes das áreas afetadas. Integre o
resultado revisado em `origin/main` mantendo o histórico do Pi.
