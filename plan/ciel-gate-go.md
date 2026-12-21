# Gate de aprovação: análise determinística no Go

Estado em 2026-12-20. Objetivo: o gate pergunta só o que precisa da decisão do
usuário, sem modelo no caminho da aprovação.

## Medição

Sessões do Ciel de 17 a 20/12: 3.021 chamadas de ferramenta, 60 pedidos de
aprovação (55 aprovados, 5 recusados). Reaplicados ao avaliador novo:

| Resultado | Pedidos |
|---|---|
| Deixam de perguntar | 22: 19 commits comuns (inclui o 35, recusado), 1 `bash -n`, 2 consultas a `core.hooksPath` |
| Continuam, agora com linha e texto do script | 10 (`lab.sh`, `check-unit.sh`, `run-tests.sh`: caminhos em variáveis) |
| Continuam como antes | 21: 7 pushes, 6 exclusões, 2 `git restore`, 5 trechos inline de Python/Node/awk, 1 script ausente |
| Não reproduzíveis hoje | 7: arquivos que mudaram ou o código do `codemode` |

Os 5 alarmes de "Verificações ignoradas" eram falsos: 2 só liam a
configuração e 3 usavam `core.hooksPath=.husky`, que liga os hooks.

## Feito

- `bash`/`sh` com arquivo: o script é lido e avaliado como Bash, com a linha
  no detalhe e o conteúdo na chave da decisão.
- `-n` passa; `git config --get core.hooksPath` e `-c core.hooksPath=<hooks do
  projeto>` não pedem revisão.
- `git commit` comum passa; `--amend` e `-a` pedem; `git push` sempre pede.

## Próximos passos

1. Execução direta (`./script.sh`) e `source` não são lidos: hoje a execução
   direta passa sem análise. Avaliar com a mesma leitura.
2. Trechos inline com variável de laço (`python3 -c "...'$f'..."`): analisar a
   parte literal e liberar quando só lê.
3. Limpeza recursiva em `/tmp` fora de repositórios.
4. Revisor com contexto (Guardian): ligar a ação ao pedido do usuário e às
   aprovações anteriores. O commit 35, recusado pelo usuário, mostra o limite
   da regra fixa: só a intenção distingue esse caso.
