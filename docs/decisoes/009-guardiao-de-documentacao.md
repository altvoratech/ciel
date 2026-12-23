# ADR-009 — Exigir o documento ligado ao código

**Estado:** Adotada em 21/12/2026.

## Problema e alternativa

Documentos ficavam desatualizados porque nada ligava uma mudança de código ao texto que a descreve. Numa simulação com 36 commits recentes que alteravam código, 15 traziam um documento relacionado.

Alternativas descartadas:

- Lista manual de pastas e documentos: seria mais um arquivo a envelhecer, e o Ciel já tem um mapa do projeto.
- Exigir qualquer arquivo `.md` no commit: aceitaria um documento sem relação com a mudança.
- Só avisar: um aviso não impede o commit.

## Escolha e consequência

O `ciel-docguard`, em Go, aplica as regras nos hooks do Git e no CI.

- **Mapa como fonte.** Um documento cobre um arquivo quando tem um link para ele, para um arquivo vizinho ou para a pasta. A mesma lógica responde à ação `docs` de `ciel_map`. Para cobrir uma pasta nova, basta criar o link no documento certo.
- **Conteúdo do Git.** O Guardião lê o índice no commit e a árvore de cada commit no push. Um link alterado apenas no disco não interfere no commit de outra sessão.
- **Documentos soltos na raiz.** O `pre-commit` e a validação local também conferem os nomes dos `.md` e `.html` na raiz. Um nome fora da lista permitida bloqueia mesmo quando o Git o ignora ou outra sessão criou o arquivo. O aviso anterior deixava exportações pessoais na raiz. A checagem não lê o conteúdo desses arquivos nem os adiciona ao Git.
- **Exceção escrita.** `Docs-Impact: none - <motivo>` libera o commit e deixa o motivo no histórico. Sem isso, a pessoa editaria um documento só para passar.
- **Falha bloqueia.** Se o Git não responde, a operação para. O guardião em Python do `editorial-manager`, origem das regras de raiz, links e segredos, trata essa falha como texto vazio.

O nome completo é Guardião de Documentação. O [Guardian](007-guardian-e-politica.md) orienta a sessão do agente e não participa destas regras.

**Evidência:** [Regras](../../go/internal/docguard/), [comando](../../go/cmd/ciel-docguard/main.go), [cobertura no mapa](../../go/internal/projectmap/docs.go).

## Verificação e limite

Testes em repositórios temporários cobrem commit, push, branch nova, arquivo apagado e segredo removido depois. Veja o [guia](../testes.md#guardião-de-documentação).

O Guardião confirma que o documento mudou, não que o texto está certo. `--no-verify` ignora os hooks locais; o CI repete as regras. Rever a escolha se `Docs-Impact` aparecer na maioria dos commits com código.
