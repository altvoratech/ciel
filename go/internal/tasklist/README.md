# Motor de tarefas por ramo

`Snapshot.Apply` calcula o próximo estado sem gravar arquivos. A ferramenta TypeScript envia `{ state, change }` por stdin a `ciel-executor --tasklist`. O processo Go responde com o snapshot por stdout ou rejeita a operação por stderr, sem iniciar o daemon Rust. Consultas leem o histórico local sem iniciar o executor.

A sessão fornece o último snapshot válido dos ancestrais do ramo e o instante da atualização. `Snapshot{}` inicia um ramo vazio. A revisão pertence ao ramo, não é um identificador global. O chamador precisa serializar as alterações no ramo ativo e só persistir resultados bem-sucedidos no JSONL. Índices são derivados; o motor não mantém um banco paralelo.

- `Change` contém a revisão lida e uma ação ou uma lista completa. O [motor](tasklist.go) valida as duas formas pelas mesmas regras. Revisão antiga, mais de 30 tarefas ou dados inválidos rejeitam a operação inteira.
- `action: "add"` acrescenta `content` sem `id`, com `status` padrão `pending`. `action: "update"` recebe o `id` e somente os campos que mudam. A ordem e os horários das demais tarefas não mudam. Uma atualização idêntica não altera revisão nem horários.
- Sem `action`, `tasks` substitui a lista na ordem desejada. O motor atribui o próximo número aos itens sem `id`. Mantenha os IDs ao renomear ou reordenar. Até `tasks: []` mantém o último número usado.
- `action: "clear"` inicia outra lista: o próximo ID é 1 e a revisão continua a avançar. Tanto na limpeza como na substituição, remover tarefas abertas exige todos os IDs removidos em `cancel`. As [métricas](../metrics/tasks.go) separam as listas. Veja os [testes de transição e reinício](tasklist_test.go).
- `pending` pode iniciar ou bloquear. `in_progress` pode bloquear ou concluir. `blocked` e `completed` só podem voltar a `in_progress`. A reabertura remove o instante de conclusão e preserva o primeiro início. `attempts` aumenta ao entrar em `in_progress`, não ao editar o texto ou consultar a lista. Snapshots antigos sem esse contador não permitem inferir tentativas anteriores. Os horários refletem observações do runtime, não uma estimativa de tempo trabalhado.
- Uma tarefa bloqueada indica motivo ou IDs de dependências. O motor rejeita ciclos e referências ausentes ou repetidas. Para retomar, mantenha as dependências concluídas na mesma lista e remova os campos de bloqueio da tarefa retomada. A conclusão de uma dependência não inicia a próxima tarefa automaticamente.

Execute `go -C go test -race ./internal/tasklist` na raiz.
