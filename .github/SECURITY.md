# Segurança do Ciel

O Ciel executa ferramentas com as permissões do usuário que iniciou a CLI.
O perfil `~/.ciel/agent/` separa credenciais e sessões das do Pi, mas não
isola o processo do sistema operacional. O [avaliador Go](../go/internal/policy/)
é obrigatório nas chamadas mediadas pela sessão, inclusive com `--no-extensions`.

## Alcance da política

O Ciel verifica ferramentas diretas, chamadas filhas (inclusive CodeMode),
operações MCP reconhecidas e Bash da sessão. O avaliador bloqueia elevação
de privilégio pelo Bash e alterações reconhecidas no perfil ativo e no
padrão (`~/.ciel/agent/`), mesmo com `--agent-dir`. Por exemplo, uma tentativa
de excluir `projects/<id>/map.sqlite` com `rm` é bloqueada antes da execução,
sem opção de aprovar. Protege o código do próprio
Ciel quando o projeto aberto é outro. Se faltar o avaliador ou a inspeção
de um alvo falhar, a chamada é bloqueada.

A análise de Bash é estática. Ela reconhece operações e caminhos, sem executar
scripts para descobrir seus efeitos. Não prevê o comportamento de programas
arbitrários, aliases, servidores MCP ou alterações concorrentes no sistema de
arquivos. O diretório temporário fora de repositórios é área de rascunho.
Uma aprovação não dá isolamento de processo.

Extensões JS executam no processo do usuário. Uma chamada via `ctx.executeTool`
passa pela política; código que usa `fs`, `child_process`, `pi.exec` ou trata
`user_bash` diretamente pode agir por conta própria. Carregue somente extensões
e servidores confiáveis. Para código de terceiros não confiável, desative as
extensões externas e use uma conta ou contêiner separado, com perfil descartável,
acesso apenas ao projeto necessário e sem credenciais do hospedeiro.

Os registros de decisão guardam regras e identificadores. O histórico normal
da conversa ainda pode conter comandos, argumentos e resultados sensíveis.

## Confiança, perguntas e aprovações

Confiar na pasta permite carregar recursos do projeto, inclusive extensões.
`--approve` controla essa confiança para a execução atual. Responder a
`ask_question` registra uma escolha na conversa. Nenhuma dessas ações aprova
uma chamada sujeita à revisão da política.

No diálogo **Aprovação necessária**, **Permitir uma vez** solicita nova
inspeção da operação. Se os achados mudarem, o Go cancela a chamada.
**Negar** mantém a recusa no ramo, inclusive após a retomada.
`/ciel reabrir <id>` permite outra revisão. Fechar o diálogo sem decidir
cancela a chamada sem registrar recusa.

**Permitir diretório neste ramo** é opcional em sessões persistidas. Só cobre
`write` e `edit` nativos quando o único motivo de revisão é o destino externo.
Confira o diretório exibido: a permissão inclui subpastas e vale ao retomar
o ramo, inclusive sem interface. Não cobre Bash, MCP, remoções ou outros riscos.
O Go verifica o destino canônico e as recusas a cada chamada. Não há concessão
para caminhos protegidos, para a raiz ou para a pasta pessoal inteira.

Use `/ciel permissoes` para consultar e `/ciel revogar <id>` ou
`/ciel revogar todas` para revogar. A revogação invalida o registro privado
também nos ramos que o herdaram. A cópia do JSONL em outro caminho não traz
permissões. Proteja o perfil e o arquivo original da sessão.

Clientes [RPC](../packages/coding-agent/docs/rpc-extension-ui.md#approval) devem
usar `method: "approval"` e `toolName` para identificar o pedido. O texto do
título, dos botões e das respostas livres não concede permissão.

## Índice e notas locais

Os [leitores Go opcionais](../docs/arquitetura/ferramentas-nativas.md) expõem
metadados de sessões e consumo do projeto ao agente, inclusive em Análise.
Consulta local não significa que o resultado ficará só no computador:
ele pode entrar na próxima requisição. `ciel_metrics` agrega todos os ramos;
separar assuntos na árvore não cria uma fronteira de confidencialidade.
Para inspecionar sem enviar o resultado ao modelo, use a CLI diretamente.

O HTML completo pode carregar ramos fora do relatório visível. Não publique
o arquivo, JSONL, traces de payload ou registros privados como evidência de
uma decisão. Prefira um exemplo sintético e uma referência ao teste.

O índice guarda IDs da árvore e datas. As métricas usam hashes para sessão,
modelo e chamadas, nomes conhecidos de ferramentas e categorias fixas.
Mensagens, raciocínio, credenciais, argumentos, saídas e textos de erro não
são copiados para as métricas. Os hashes permitem correlação e não oferecem
anonimato contra quem já conhece os identificadores.

As notas ficam em `memory.sqlite`, em texto sem criptografia. Em Unix o Ciel
cria a pasta do projeto com modo `0700` e os bancos com `0600`. Os comandos
locais não enviam notas à rede. `prompt --memory` inclui a nota selecionada
na conversa. A separação por projeto organiza os dados; processos com acesso
ao perfil podem ler os bancos.

O Markdown filtrado do `/digest` remove a nota anexada ao pedido, inclusive
em sessões antigas. O HTML do `/digest` e o `/export` contêm a conversa
completa. Excluir a nota do banco não altera cópias já salvas na sessão.

## Operações privilegiadas

`secure_sudo` exige seleção explícita, projeto confiável, terminal interativo
local e chamada direta do modelo. Não funciona em Windows, RPC, impressão ou
chamadas filhas. Requer `npm run build:native`, `/usr/bin/sudo` com suporte a
`-A` e `SUDO_ASKPASS` apontando para um auxiliar de autenticação local.
O auxiliar e o programa solicitado precisam ter caminhos absolutos, arquivos
executáveis e, após resolver links, pertencer a root, sem escrita por grupo
ou outros, inclusive nos diretórios pais.

O seletor mostra o diretório, o programa, os argumentos e o prazo antes da
execução. A aprovação vale para uma chamada. O Ciel passa os argumentos sem
shell e limita o ambiente. `sudo -k -A` ignora a credencial em cache e, se
necessário, obtém a senha diretamente do auxiliar. Digite a senha apenas nesse
diálogo do sistema. A ferramenta não recebe um campo de senha. Os argumentos e
a saída do programa fazem parte da conversa. A verificação de caminhos não
garante o comportamento de um programa executado como root.

## Limites de confiança

Extensões, ferramentas, configurações do shell e arquivos de projeto podem
influenciar a execução. Instruções em `AGENTS.md`, comentários e conteúdo
recebido pelo agente também podem alterar o comportamento do modelo.
Para trabalhar com código não confiável, use um ambiente isolado e controle
os arquivos, credenciais e acessos de rede disponíveis nele.

O uso de `CIEL_OFFLINE=1` desativa a rede de inicialização; enviar uma
mensagem ainda contata o provedor configurado.

## Servidor local

`ciel-server` escuta em `127.0.0.1` e oferece o webchat, a [API de conversas
e aprovações](../web/contract/routes.md) e `GET /healthz`. Abra a URL exata
impressa pelo servidor. A verificação de `Host` e origem restringe requisições
do navegador, mas o servidor ainda não autentica o cliente. Outros processos
com acesso à porta local podem ler conversas, enviar pedidos e responder a
aprovações. Use o servidor apenas em ambiente local confiável. A CLI funciona
com o servidor desligado.

## Comunicar uma vulnerabilidade

Procure a opção **Report a vulnerability** na
[área de segurança do fork](https://github.com/altvoratech/ciel/security).
Se a opção estiver indisponível, solicite um canal privado aos mantenedores
sem publicar detalhes da falha.

Inclua o commit, o sistema operacional, a configuração relevante, uma
reprodução mínima, o resultado observado e o impacto. Remova chaves, tokens,
histórico de conversas e dados de terceiros antes de compartilhar registros.

Indique qual limite de acesso foi ultrapassado pelo Ciel. Por exemplo, explique
se a falha permite ao processo acessar dados ou executar ações além das
permissões concedidas. Para um problema exclusivo do projeto original,
consulte a [política do Pi](https://github.com/earendil-works/pi/security/policy).
