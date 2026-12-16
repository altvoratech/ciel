# Segurança do Ciel

O Ciel executa ferramentas com as permissões do usuário que iniciou a CLI.
O perfil `~/.ciel/agent/` separa credenciais e sessões das do Pi, mas não
isola o processo do sistema operacional. As aprovações nativas estão previstas
na [fase 4](TODO.md).

## Limites de confiança

Extensões, ferramentas, configurações do shell e arquivos de projeto podem
influenciar a execução. Instruções em `AGENTS.md`, comentários e conteúdo
recebido pelo agente também podem alterar o comportamento do modelo.
Para trabalhar com código não confiável, use um ambiente isolado e controle
os arquivos, credenciais e acessos de rede disponíveis nele.

O servidor Go atual escuta em `127.0.0.1` e oferece apenas `GET /healthz`.
O uso de `CIEL_OFFLINE=1` desativa a rede de inicialização; enviar uma
mensagem ainda contata o provedor configurado.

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
