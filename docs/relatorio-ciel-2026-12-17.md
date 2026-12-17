# Ciel — Relatório de implementação de 17/12/2026

**Skills, CodeMode e Project Map · CLI e sessão compartilhada**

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

A lista de inicialização do terminal mostra as skills encontradas no disco.
Antes, com mais de 12 skills elegíveis e busca disponível, o modelo recebia
uma instrução de busca e até três skills citadas pelo nome. Sem uma menção
explícita, ele podia desconhecer todas as especialidades disponíveis.

Agora o prompt padrão apresenta **nome e descrição de cada skill elegível**.
O modelo pode avaliar se ela ajuda a tomar uma decisão ou verificar algo
específico. Uma palavra em comum com o pedido não obriga a leitura.

- Em catálogos grandes, com busca direta disponível, cada skill ocupa uma linha.
  `ciel_skill_search` fornece o caminho sob demanda. O catálogo permanece
  estável entre pedidos mesmo quando o usuário menciona uma skill pelo nome.
- Em catálogos menores, os caminhos já aparecem junto das descrições.
- O catálogo não inclui o corpo dos arquivos. Skills com
  `disable-model-invocation: true` ficam reservadas ao comando `/skill:nome`.

A descrição vem do próprio arquivo da skill. Se ela não explicar quando a
skill é útil, o Ciel não inventa critérios. Exibir todas as descrições pode
aumentar o contexto inicial em relação ao modo compacto.

## 2. Escolha de ferramentas

| Situação | Orientação apresentada ao modelo |
| --- | --- |
| Conferir um arquivo conhecido | Uma leitura direta pode resolver a tarefa. |
| Localizar um símbolo e avaliar uma mudança | Consultar `symbols` no `ciel_map`. Com o caminho encontrado, `impact` mostra consumidores e `deps` mostra dependências. |
| Comparar o uso de uma propriedade em vários componentes | O CodeMode pode agrupar leituras independentes e devolver caminhos, linhas e trechos relevantes. |
| Uma leitura falhou ou voltou incompleta | Registrar a lacuna junto dos resultados obtidos. `Promise.allSettled` permite aproveitar as leituras que deram certo. |
| O mapa não encontrou consumidores | Conferir as páginas restantes e verificar o código. Imports dinâmicos podem escapar à análise estática. |

## 3. Project Map dentro do CodeMode

Quando os dois recursos estão disponíveis, o prompt inclui um exemplo de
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
| Sem configuração adicional de skills | Mostra nome e descrição das skills elegíveis. |
| `CIEL_SKILLS_MODE=compact` | Para catálogos grandes com busca direta, mostra a orientação de busca e até três skills mencionadas. |
| `CIEL_SKILLS_MODE=native` | Inclui os caminhos de todas as skills elegíveis. |
| `CIEL_CODEMODE_PROMPT=0` | Desliga o complemento de orientação do Ciel, sem desativar a ferramenta. |

## 5. Verificação técnica

Os testes usaram perfis temporários e provedores simulados, sem chamadas
pagas. Foram executadas as verificações aplicáveis do `AGENTS.md`.

| Verificação | Resultado |
| --- | --- |
| `npm run check` na raiz | Passou |
| Vitest: modos, CodeMode, governança, skills e prompt do sistema | 101 testes passaram em 5 arquivos |
| Vitest isolado: prompt da sessão | 24 testes passaram em 1 arquivo |
| `npm --prefix packages/coding-agent run build` | Build concluído |
| `node scripts/ciel-smoke.mjs .artifacts/ciel` | Passaram os cenários de CLI, RPC, retomada, memória, credenciais e aprovações |
| `git diff --check` | Passou |

Os testes comprovam que o modelo recebe as orientações e que as ferramentas
funcionam juntas. Para avaliar a escolha espontânea do modelo, vale observar
se ele usa o mapa para identificar consumidores, se recorre ao CodeMode
quando há vários arquivos e se aponta evidências incompletas. Uma comparação
de custo e tempo exige repetir a mesma tarefa na mesma revisão, com o mesmo
modelo e nível de esforço.

## Referências no código

- Catálogo e busca: [skills.ts](../packages/coding-agent/src/core/skills.ts) e [ciel-skills.ts](../packages/coding-agent/src/core/ciel-skills.ts).
- Orientações por modo: [ciel-mode.ts](../packages/coding-agent/src/core/ciel-mode.ts) e [system-prompt.ts](../packages/coding-agent/src/core/system-prompt.ts).
- Ferramentas: [ciel-map.ts](../packages/coding-agent/src/core/ciel-map.ts) e [codemode/tool.ts](../packages/coding-agent/src/extensions/codemode/tool.ts).
- Textos editáveis: [orientações gerais](../packages/coding-agent/docs/ciel/append.md) e [CodeMode](../packages/coding-agent/docs/ciel/codemode.md).
- Testes: [modos e integração](../packages/coding-agent/test/suite/agent-session-modes.test.ts) e [prompt do sistema](../packages/coding-agent/test/system-prompt.test.ts).
