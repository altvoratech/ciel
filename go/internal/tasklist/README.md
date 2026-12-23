# Motor de tarefas por ramo

`Snapshot.Apply` calcula o próximo estado sem gravar arquivos. A ferramenta TypeScript envia `{ state, change }` por stdin a `ciel-executor --tasklist`. O processo Go responde com o snapshot por stdout ou rejeita a operação por stderr, sem iniciar o daemon Rust. Consultas leem o histórico local sem iniciar o executor.

A sessão fornece o último snapshot válido dos ancestrais do ramo e o instante da atualização. `Snapshot{}` inicia um ramo vazio. A revisão pertence ao ramo, não é um identificador global. O chamador precisa serializar as alterações no ramo ativo e só persistir resultados bem-sucedidos no JSONL. Índices são derivados; o motor não mantém um banco paralelo.

- `Change` contém a revisão lida, a lista completa na ordem desejada e os IDs cancelados explicitamente. Uma revisão antiga, uma omissão de tarefa aberta ou uma entrada inválida rejeita a operação inteira. `tasks: []` só limpa trabalho aberto quando todos os IDs abertos constam em `cancel`.
- Ao cadastrar um item sem ID, o motor atribui o próximo número do ramo. Não reutiliza IDs após limpeza. O cadastro pode registrar trabalho já iniciado, bloqueado ou concluído. A partir daí, envie o ID inclusive ao renomear ou reordenar. Uma atualização idêntica não altera revisão nem horários.
- `pending` pode iniciar ou bloquear. `in_progress` pode bloquear ou concluir. `blocked` e `completed` só podem voltar a `in_progress`. A reabertura remove o instante de conclusão e preserva o primeiro início. `attempts` aumenta ao entrar em `in_progress`, não ao editar o texto ou consultar a lista. Snapshots antigos sem esse contador não permitem inferir tentativas anteriores. Os horários refletem observações do runtime, não uma estimativa de tempo trabalhado.
- Uma tarefa bloqueada indica motivo ou IDs de dependências. O motor rejeita ciclos e referências ausentes ou repetidas. Para retomar, mantenha as dependências concluídas na mesma lista e remova os campos de bloqueio da tarefa retomada. A conclusão de uma dependência não inicia a próxima tarefa automaticamente.

Execute `go -C go test -race ./internal/tasklist` na raiz.
