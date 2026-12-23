# Semântica local do pi-env

O [protocolo](protocol.md) descreve os frames. O [cliente Go](../../../go/internal/executor/client.go)
abre o daemon localmente. A [suíte de Env](../test/local.test.ts) usa uma
segunda conexão, independente do cliente Go, para comparar o comportamento
com o Node no Linux.

## Arquivos

- `open` sem `mode` exige arquivo regular. `noFollow` recusa o último
  componente se for um link. Renomear ou substituir o arquivo não troca o
  conteúdo apontado pelo identificador aberto. `close` o invalida (`EBADF`).
- `readdir` pagina as entradas, pula as removidas e preserva em `raw` os
  bytes de nomes inválidos em UTF-8. `listFiles` percorre em profundidade,
  respeita exclusões Git e lista links sem segui-los. Ao atingir um limite,
  informa `truncated`; o mapa recusa o inventário parcial.
- `scanLines` desconta o BOM inicial. `readText` o preserva, conta o texto
  decodificado com substituição para UTF-8 inválido e limita o prefixo
  transferido. A [comparação tripla](../../../scripts/ciel-read-contract.mjs)
  cobre fronteiras de blocos e truncamento.
- `write` cria os diretórios ausentes por padrão. Não se repete uma escrita
  se a conexão cair antes da confirmação: os bytes podem já estar no disco.

## Processos e monitoramento

- Em `exec`, uma string passa pelo shell e `argv` preserva argumentos literais.
  Código de saída, falha ao iniciar e interrupção são resultados distintos.
  A janela de saída informa bytes e quebras de linha omitidos em `skipped`.
- `process` usa canais separados para entrada, saída e erros. A ponte
  preserva a saída parcial recebida antes do cancelamento. Veja os
  [testes de processo](../test/process.test.ts) e o [contrato do executor](../../../contracts/README.md#executor-privado).
- `watch` sinaliza `ready` após estabelecer a cobertura. Os eventos nativos
  disparam uma nova comparação; o modo `polling` compara periodicamente.
  A suíte testa substituição, renomeação e remoção em ambos os modos.
