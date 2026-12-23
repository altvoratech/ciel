# Go e Rust no Ciel: onde cada linguagem ajuda

**23 de dezembro de 2026 · Investigação de arquitetura · Nenhuma migração aprovada**

Se fôssemos escolher hoje, em que parte do Ciel valeria testar Rust no lugar de Go? O primeiro candidato é a análise dos arquivos alterados no Project Map, não o mapa inteiro. Para o motor de políticas, a recomendação é manter a decisão em Go e distinguir essa tarefa do controle de processos no Linux.

O [experimento sobre o AGENTS.md](agents-md-e-escolha-de-linguagem.md) mediu como as instruções mudaram a recomendação de um classificador. Não mediu a execução do Ciel. Esta análise separa o que o código faz hoje, a vantagem técnica possível e a evidência necessária para justificar uma mudança.

## O que cada linguagem oferece

| Problema | Onde está a vantagem | Qual é o custo ou limite |
|---|---|---|
| Percorrer bytes, reutilizar buffers e controlar alocações | Rust permite controlar a duração dos dados sem um coletor de lixo obrigatório. | Não elimina alocações, cópias nem espera por disco. Go também permite reutilizar buffers. |
| Integrar bibliotecas nativas e recursos do Linux | Rust permite representar a posse de descritores e liberar recursos ao sair do escopo. É uma boa opção para concentrar operações nativas no daemon existente. | Chamadas externas ainda exigem cuidado. Rust não concede isolamento por si só. |
| Coordenar consultas, cancelamento e trabalho concorrente | Em Go, goroutines, canais e `context` já integram os componentes do Ciel. | O coletor de lixo pode influenciar memória e latência. É preciso medir antes de atribuir uma demora a ele. |
| Implementar regras, serviços, transações e relatórios | Go permite manter essas operações junto dos consumidores atuais, sem introduzir outro protocolo. | Regras complexas exigem testes independentemente da linguagem. O tempo pode estar no Git, na rede ou no SQLite. |

Essas vantagens dependem do trabalho. Um processo Rust separado pode economizar tempo de análise e ainda tornar a consulta mais lenta ao copiar dados entre processos.

## Project Map: o caminho de uma alteração

Ao editar um arquivo e pedir uma nova consulta, nem tudo passa pelo mesmo componente:

1. O daemon Rust [lista arquivos](../../rust/crates/env/src/list.rs) e [acompanha mudanças](../../rust/crates/env/src/watch.rs). O [inventário em Go](../../go/internal/projectmap/inventory.go) recebe os caminhos e os eventos. Listar um caminho não significa que o daemon já leu seu conteúdo.
2. O [índice Go](../../go/internal/projectmap/index.go) compara metadados, reaproveita dados válidos e lê o que precisa verificar. Para fontes analisáveis, calcula o hash do conteúdo. Assets e arquivos grandes têm tratamento diferente.
3. Os [analisadores](../../go/internal/projectmap/parse.go) extraem informações como imports e símbolos. Para várias linguagens o Go já chama o Tree-sitter nativo. Trocar o código que o chama não equivale a trocar o analisador inteiro.
4. Go [monta o grafo](../../go/internal/projectmap/graph.go), mantém a transação SQLite e [responde à consulta](../../go/internal/projectmap/query.go).

**Primeiro teste:** medir separadamente inventário, leitura, hash, análise, resolução do grafo e SQLite. Se a análise dominar o tempo, comparar o caminho atual com um protótipo Rust que processe os arquivos alterados e devolva apenas os dados extraídos. Manter a autoridade sobre cache, grafo, histórico e consultas em Go durante a comparação. Não enviar o texto completo dos arquivos de um processo ao outro só para analisá-lo.

Se a maior parcela estiver no SQLite ou na reconstrução do grafo, mudar o analisador de linguagem não ataca o problema observado. Se o custo estiver nas alocações, comparar primeiro com a reutilização de buffers em Go.

## Política: decidir não é executar

O [motor Go](../../go/internal/policy/policy.go) classifica ações e determina quando bloquear ou pedir aprovação. O [executor nativo](../../rust/crates/env/src/exec.rs) gerencia processos, leitores e cancelamento. As duas responsabilidades têm critérios diferentes de sucesso.

Exemplo: a [inspeção de comandos Git](../../go/internal/policy/shell.go) classifica `GIT_INDEX_FILE` como alvo indireto. Informar `git -C` não muda essa classificação. Reescrever a mesma regra em Rust reproduziria o bloqueio. A questão é qual alvo a política consegue verificar e qual orientação deve dar, não a velocidade do código.

Se no futuro houver necessidade de isolamento com Landlock, seccomp ou namespaces, avaliar essa integração na camada nativa. Isso não transfere a decisão de autorização para o daemon. O exemplo não afirma que esses mecanismos já estejam ativos no Ciel. Ver [governança](../arquitetura/governanca.md) e [protocolos](../arquitetura/protocolos.md).

## Demais componentes

| Componente | Recomendação para o Ciel atual | O que justificaria reavaliar |
|---|---|---|
| [Docguard](../../go/internal/docguard/) | Manter regras, Git e cobertura documental em Go. | Medição que separe o custo do Git da análise de documentos. |
| [Histórico](../../go/internal/history/), [métricas](../../go/internal/metrics/) e [exportação HTML](../../go/internal/exporthtml/) | Manter consultas, agregação e templates em Go. | Perfil mostrando custo alto de processamento, não apenas de leitura ou consultas. |
| [Servidor HTTP](../../go/internal/server/) e [ponte do executor](../../go/internal/executor/) | Manter coordenação e comunicação em Go. | Latência ou consumo acima de um orçamento definido sob carga representativa. |
| [Varredura de texto](../../rust/crates/env/src/scan.rs) e processos | Manter operações nativas em Rust. | Necessidade concreta que o daemon atual não atenda. |
| [Scanner de manutenção](../../scripts/cleanup-scan.ts) | Manter TypeScript por enquanto. O scanner já consome o inventário nativo, mas lê o texto e usa a árvore sintática do TypeScript. | Medir busca de duplicações, leitura e análise separadamente. Testar Rust apenas na etapa cara, comparando também os candidatos detectados. Não é uma migração de Go. |

## Como comparar sem confundir os resultados

A [referência histórica](../testes.md#mapa-do-projeto) registrou, com 9.356 arquivos, `overview` em 5,75 s com quatro analisadores e 20,67 s com um. Sem edição, consultas seguintes levaram 0,35–0,49 s. O pico de 144 MiB era o maior valor de um processo, não o total. Esses dados comparam níveis de paralelismo de uma versão anterior, **não Go contra Rust**.

Para uma nova comparação:

1. Usar as mesmas árvores de 1.000, 10.000 e 100.000 arquivos, com distribuição registrada de tamanhos, linguagens e assets. Confirmar que o inventário não foi truncado. Usar perfis descartáveis e o mesmo hardware, versões, paralelismo e opções de compilação.
2. Separar índice vazio, consulta sem edição e edição de um único arquivo na mesma conexão. Medir também reabertura do processo com índice existente. Não confundir índice vazio com cache de disco frio.
3. Alternar a ordem das variantes. Registrar repetições, mediana e percentil 95 do tempo de ponta a ponta, CPU, pico de memória do conjunto de processos, alocações por etapa e bytes transferidos pela ponte. Não somar picos individuais ocorridos em instantes diferentes.
4. Exigir resultados equivalentes em imports, símbolos, grafo e consultas, inclusive após renomeação e exclusão. Repetir os [testes incrementais](../../go/internal/projectmap/index_test.go) e verificar cancelamento, perda do daemon, limites de leitura, exclusões do perfil e reversão da transação após falha.

**Quando reabrir:** se uma etapa medida estiver comprometendo o uso real, definir antes do protótipo o ganho mínimo necessário e a regressão máxima aceitável nos demais cenários. Só propor mudança se o ganho persistir de ponta a ponta e justificar o custo de manter mais uma interface entre Go e Rust. Até lá, a divisão atual é o ponto de comparação, não uma obrigação para novos componentes.
