# Templates de prompt

Um template transforma um arquivo Markdown em um comando `/nome`. Use-o para
repetir um pedido com argumentos, sem escrever uma extensão.

Os templates pessoais ficam em `~/.ciel/agent/prompts/` e os do projeto em
`.ciel/prompts/`. Os [recursos internos do Ciel](../prompts/) compõem o
[prompt do sistema](../../../docs/ciel.md#modos-e-contexto) e não viram comandos.

<a id="create-a-template"></a>

## Criar um template

Crie `~/.ciel/agent/prompts/review.md`:

```markdown
---
description: Revisar alterações no índice do Git
argument-hint: "[foco]"
---
Revise as alterações no índice. Priorize ${1:-correção, segurança e tratamento de erros}.
```

O nome do arquivo define o comando `/review`. A sugestão do editor exibe
`description` ou, se ausente, a primeira linha não vazia.

`argument-hint` é opcional. Use `<argumento>` para argumentos obrigatórios
e `[argumento]` para opcionais.

Em uma sessão aberta, execute `/reload` depois de adicionar ou alterar um template.

<a id="invoke-a-template"></a>

<a id="use-a-template"></a>

## Usar um template

Digite o comando no editor:

```text
/review
/review concorrência
```

O Ciel expande o texto antes de enviá-lo ao agente. As extensões recebem a
entrada original pelo evento `input`, exceto quando um comando de extensão
com o mesmo nome já tratou a entrada.

| Sintaxe | Resultado |
|---|---|
| `$1`, `$2`, … | Argumento na posição indicada |
| `$@` ou `$ARGUMENTS` | Todos os argumentos separados por espaços |
| `${1:-padrão}` | Primeiro argumento ou valor padrão |
| `${@:-padrão}` | Todos os argumentos ou valor padrão |
| `${@:N}` | Argumentos a partir da posição `N` |
| `${@:N:L}` | `L` argumentos a partir da posição `N` |

`/review "compatibilidade da API"` passa um só argumento. Aspas só abrem
um grupo no início do argumento. Apóstrofos no meio de palavras e aspas sem
fechamento permanecem no texto. Dentro do grupo, uma barra invertida antes
da mesma aspa preserva a aspa: `/review "rota \"rápida\""` passa `rota "rápida"`.
Outras barras invertidas permanecem como digitadas.

<a id="choose-where-it-loads"></a>

<a id="add-it-to-pi"></a>

## Configurar a descoberta

Os diretórios padrão carregam apenas arquivos `.md` diretamente dentro deles.

Para arquivos em subdiretórios, indique os caminhos nas
[configurações](settings.md#resources) ou use caminhos e padrões no
[manifesto de um pacote](packages.md).

Os comandos do projeto aparecem no editor após a confirmação de
[confiança no projeto](security.md#understand-project-trust). Revise os
templates antes de confiar em um projeto desconhecido.
