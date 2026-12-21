# Quem dispara uma exportação e quem fornece os dados?

**Estado:** comparação histórica da sessão 008, especialmente linhas 3042–3088 e 4115. Os números são observações da integração na época, não uma verificação da versão instalada hoje. Os projetos externos não são dependências do Ciel.

| Sistema estudado | Disparo | Dados e limite |
|---|---|---|
| Pi/Ciel | Comando do cliente ou API da sessão | O runtime conhece árvore e folha; o consumidor escolhe a projeção. |
| OpenCode | Plugin TUI, subprocesso via Bun | `ctx.client.experimental.session.export()` fornecia uma estrutura de sessão já filtrada. Usar a mesma API do comando nativo não significa receber eventos brutos. |
| Claude Code | Skill registra o comando; hook `UserPromptSubmit` intercepta | O caminho do transcript permitiu congelar JSONL e alimentar Go e SDK com os mesmos bytes. A API de mensagens não devolveu todos os registros operacionais. |
| Antigravity | Hook `PreInvocation` e término local | O caminho vinha do evento. Houve exportação sem chamada Gemini; a expansão anterior da skill podia afetar o próximo pedido. |
| my-agent-v2 | Aplicação própria com Claude Agent SDK | Eventos em streaming e armazenamento seletivo no SQLite. Reconstrução pela aplicação não equivale ao histórico bruto. |
| Ciel Export | Binário Go chamado por integrações | Traduz representações distintas. Normalizar, omitir eventos e sanitizar dados são operações diferentes. |

## Evidência e limite

Na comparação Claude, 908 registros deram 259 mensagens do SDK e 186 no HTML. Resultados de ferramenta podem estar associados à chamada em vez de virarem cartões. O SDK usou `sessionStore` em memória; nem aquela API nem os contadores comprovam o payload exato. Um hook bloqueando o envio após produzir o arquivo evita uma inferência que acrescentaria eventos ao próprio objeto analisado.

A versão ativa do plugin era uma cópia em cache. Recarregar plugins não sincronizou o código local; atualizar marketplace e plugin mudou a cópia instalada. Antes de atribuir uma divergência ao conversor, comparar versão e bytes da fonte efetivamente executada. A atualização do guia do Antigravity e a fidelidade do digest externo pertencem ao outro repositório.

**Para repetir:** fixe um único snapshot privado, compare tipos, IDs e associações antes da renderização e conte chamadas extras ao provedor. Para o Ciel, escolha o [recorte correto](../arquitetura/observabilidade.md). Não armazenar transcrições ou prompts privados nesta nota.
