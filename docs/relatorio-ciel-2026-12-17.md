# Ciel — Relatório de implementação de 17/12/2026

**Skills, CodeMode, índice interno, terminal e exportação de sessões**

O Ciel passou a explicar ao modelo quais recursos podem ajudar em cada tarefa e
como combiná-los. A escolha continua com o modelo. As verificações estáticas, o
build, os 125 testes selecionados e o teste de integração da CLI passaram.
O efeito sobre a qualidade das respostas, o tempo e o consumo de tokens ainda
precisa ser medido em uso real.

## O que motivou a mudança

No teste com Qwen 3.8 Max em `xhigh` no `blense-ecossistem`, o modelo usou o
mapa, mas quase não recorreu ao CodeMode. Em uma tentativa de exclusão, a
recusa do usuário permitiu esclarecer que o componente servia como wrapper.
O modelo corrigiu o componente depois de receber esse contexto.

Esse episódio motivou uma orientação específica: a falta de consumidores
conhecidos no mapa não prova que um arquivo pode ser excluído. O comportamento
de aprovação e recusa já existia antes desta entrega.

## 1. Descoberta de skills

Na primeira versão desta entrega, o prompt incluía nome e descrição de cada
skill elegível. A revisão posterior adotou a **busca sob demanda** como padrão
para catálogos de qualquer tamanho. A listagem anterior continua disponível
com `CIEL_SKILLS_MODE=index`.

Com `ciel_skill_search` diretamente disponível e `read` ou `bash` ativo, o
modelo recebe uma orientação de busca e até três skills citadas pelo nome
no pedido. A busca devolve até cinco sugestões com descrição e caminho.
Uma palavra em comum com o pedido não obriga a leitura. Skills com
`disable-model-invocation: true` ficam reservadas ao comando `/skill:nome`.

No teste com 78 skills em um perfil temporário, o terminal mostrou
`[Skills] 78 · sob demanda`. O pedido capturado pelo provedor local incluiu
a ferramenta de busca sem listar os 78 nomes. **Ctrl+O** revelou os caminhos.

## 2. Escolha de ferramentas

| Situação | Orientação apresentada ao modelo |
| --- | --- |
| Conferir um arquivo conhecido | Uma leitura direta pode resolver a tarefa. |
| Localizar um símbolo e avaliar uma mudança | Consultar `symbols` no `ciel_map`. Com o caminho encontrado, `impact` mostra consumidores e `deps` mostra dependências. |
| Comparar o uso de uma propriedade em vários componentes | O CodeMode pode agrupar leituras independentes e devolver caminhos, linhas e trechos relevantes. |
| Uma leitura falhou ou voltou incompleta | Registrar a lacuna junto dos resultados obtidos. `Promise.allSettled` permite aproveitar as leituras que deram certo. |
| O mapa não encontrou consumidores | Conferir as páginas restantes e verificar o código. Imports dinâmicos podem escapar à análise estática. |

## 3. Índice interno do Ciel dentro do CodeMode

`ciel_map` consulta o índice interno, atualizado sob demanda. O gerador do
Project Map grava os relatórios em `project-map/out/`. A política Go
protege o índice do perfil padrão mesmo quando a sessão usa `--agent-dir`.

Quando CodeMode e `ciel_map` estão disponíveis, o prompt inclui um exemplo de
consulta a `tools.ciel_map`. Ele mostra como interpretar a resposta em JSON
e usar `nextOffset` como `offset` para buscar a página seguinte.

Em **Build**, o exemplo usa `codemode`. Em **Análise** e **Plan**, usa
`ciel_consulta`, que só acessa leitores nativos ativos. Cada chamada interna
continua sujeita à política da sessão.

**Cenário validado:** em um projeto temporário, dois arquivos importavam
`lib.ts`. O teste limitou a consulta a um consumidor por página. O script
buscou as duas páginas, leu os dois arquivos em paralelo e devolveu os
trechos esperados. O fluxo passou em Build e Plan. Em Build, o mapa estava
disponível apenas dentro do script.

## 4. Como experimentar

Para incluir o CodeMode na sessão interativa, na raiz do projeto:

```sh
ciel --tools +codemode
```

A mudança orienta o uso das ferramentas disponíveis. A ativação automática
do CodeMode em todas as sessões não faz parte desta entrega.

| Configuração | Efeito |
| --- | --- |
| Sem configuração adicional de skills | Usa a busca sob demanda quando há busca direta e uma ferramenta de leitura. |
| `CIEL_SKILLS_MODE=index` | Inclui o nome e a descrição das skills elegíveis no prompt quando a busca está disponível. |
| `CIEL_SKILLS_MODE=native` | Inclui os caminhos de todas as skills elegíveis. |
| `CIEL_CODEMODE_PROMPT=0` | Desliga o complemento de orientação do Ciel, sem desativar a ferramenta. |

## 5. Verificação técnica

Os testes da primeira versão usaram perfis temporários e provedores simulados, sem chamadas
pagas. Foram executadas as verificações aplicáveis do `AGENTS.md`.

| Verificação | Resultado |
| --- | --- |
| `npm run check` na raiz | Passou |
| Vitest: modos, CodeMode, governança, skills e prompt do sistema | 101 testes passaram em 5 arquivos |
| Vitest isolado: prompt da sessão | 24 testes passaram em 1 arquivo |
| `npm --prefix packages/coding-agent run build` | Build concluído |
| `node scripts/ciel-smoke.mjs .artifacts/ciel` | Passaram os cenários de CLI, RPC, retomada, memória, credenciais e aprovações |
| `git diff --check` | Passou |

Na revisão posterior, os testes de modos cobriram catálogos de 7 e 15 skills.
Os 14 [testes de Bash](../packages/coding-agent/test/bash-view.test.ts)
passaram com os executores Node e Rust em Linux. No terminal, `ciel --continue`
restaurou os resultados e as durações. **Ctrl+O** revelou o script original
com o prefixo configurado. Veja a [visualização do Bash](ciel.md#visualização-do-bash).

Os testes comprovam que o modelo recebe as orientações e que as ferramentas
funcionam juntas. Para avaliar a escolha espontânea do modelo, vale observar
se ele usa o mapa para identificar consumidores, se recorre ao CodeMode
quando há vários arquivos e se aponta evidências incompletas. Uma comparação
de custo e tempo exige repetir a mesma tarefa na mesma revisão, com o mesmo
modelo e nível de esforço.

## 6. Exportação de sessões

Para obter o diálogo em Markdown no Ciel, use **`/export`**, abra o HTML,
selecione um ramo na árvore e clique em **↓ Markdown**. O navegador gera o
arquivo `.md` no momento do clique, sem chamar a CLI Go ou um modelo. O
botão **↓ JSONL** salva a sessão completa, incluindo os outros ramos.

O Markdown reúne os pedidos e as respostas finais em texto, respeita a
última edição de contexto de cada mensagem e omite raciocínio, ferramentas,
anexos e blocos de código delimitados. Os filtros de credenciais, emails e
caminhos pessoais são heurísticos. O HTML e o JSONL contêm a sessão original.

**Digest do Ciel.** A tela independente em `internal/digest/viewer.html`
foi substituída pelo visualizador do Pi com um painel de métricas, turnos
e alertas do Guardian. `/digest` e `ciel digest --html --dir .` ainda usam
Go para montar esse HTML e preparar os downloads Markdown e JSON do ramo
selecionado na geração. `ciel digest` no terminal mostra contadores e alertas
sem a conversa. As opções `--markdown`, `--json` e `--excerpts` foram
retiradas do digest de sessões. A leitura de um export Markdown do OpenCode
por arquivo ou stdin continua disponível.

**Plugin do OpenCode.** No repositório independente `~/projetos/ciel-export`,
`/export-html` ganhou o botão Markdown ao lado de JSON e alertas do Guardian
que levam à mensagem correspondente quando as ferramentas estão incluídas.
`/export-digest` baixa o resumo em Markdown ou JSON, respeitando o modo
sanitizado ou privado. O binário instalado em `~/.local/bin/ciel-export` foi
atualizado. Esses recursos aparecem nos novos HTMLs gerados pelo plugin.

### Validação da exportação

- **Ciel:** passaram `npm run check`, `npm run build:offline`, `make build`,
  os 36 testes de exportação HTML, os testes Go de CLI, digest e histórico
  e `node scripts/ciel-smoke.mjs .artifacts/ciel`. No Chrome, os dois ramos
  produziram Markdown distintos e o JSONL preservou ambos.
- **Ciel Export:** passaram `go vet ./...` e `go test -count=1 -p 2 -race -cover ./...`.
  No Chrome, foram conferidos os downloads da transcrição completa, da
  transcrição sem ferramentas nem raciocínio e dos dois modos de digest,
  além do salto pelo alerta do Guardian.

## 7. Retomada no próprio Ciel

O desenvolvimento das próximas fases passa a ser conduzido no Ciel. A base
do Ciel antes das mudanças de exportação era `fa8d3159f`. As entregas do
Ciel e do plugin têm commits locais independentes. Os arquivos HTML,
Markdown e a pasta `sessions/` gerados durante
o uso local não fazem parte da implementação.

**Pendência de arquitetura:** o Guardian já aparece na transcrição do plugin
do OpenCode. No Ciel, ainda está no `/digest`. A proposta para a próxima
fase é integrá-lo ao `/export` e eliminar a montagem duplicada de HTML no Go,
preservando o resumo local e as métricas. Essa migração ainda não foi feita.

Na revisão do **`/digest` do Ciel**, o Chrome revelou problemas que os
testes do conteúdo embutido não detectaram:

- Com falhas em apenas um dos dois turnos, **Falhas** e **Guardian** mostraram “1 de 2”,
  mas os dois turnos continuaram visíveis. Usar um filtro lateral também
  retirou o destaque do filtro ativo no painel.
- Ao mudar para um ramo sem ferramentas, o pedido compartilhado continuou
  mostrando três falhas do ramo original. Os downloads do painel também
  permanecem vinculados ao ramo usado na geração.
- O painel decodifica a sessão pela segunda vez e o Go mantém uma cópia
  da paleta escura. A próxima revisão deve testar o HTML no navegador com
  dois ramos e resultados de ferramenta em listas de blocos, como no runtime.

## Referências no código

- Catálogo e busca: [skills.ts](../packages/coding-agent/src/core/skills.ts) e [ciel-skills.ts](../packages/coding-agent/src/core/ciel-skills.ts).
- Orientações por modo: [ciel-mode.ts](../packages/coding-agent/src/core/ciel-mode.ts) e [system-prompt.ts](../packages/coding-agent/src/core/system-prompt.ts).
- Ferramentas: [ciel-map.ts](../packages/coding-agent/src/core/ciel-map.ts) e [codemode/tool.ts](../packages/coding-agent/src/extensions/codemode/tool.ts).
- Textos editáveis: [orientações gerais](../packages/coding-agent/docs/ciel/append.md) e [CodeMode](../packages/coding-agent/docs/ciel/codemode.md).
- Testes: [modos e integração](../packages/coding-agent/test/suite/agent-session-modes.test.ts) e [prompt do sistema](../packages/coding-agent/test/system-prompt.test.ts).
- Exportação: [visualizador nativo](../packages/coding-agent/src/core/export-html/template.js), [testes de Markdown](../packages/coding-agent/test/export-html-markdown.test.ts) e [contrato do digest](ciel.md#session-digest-export-para-revisão).
- Digest do Ciel: [painel](../packages/coding-agent/src/core/export-html/digest.js), [geração do HTML](../internal/digest/render.go) e [análise do ramo](../internal/digest/session.go).
