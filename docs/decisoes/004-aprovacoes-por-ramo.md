# ADR-004 — Autorizar diretórios no ramo

**Estado:** Adotada. Registro retrospectivo em `a79eba956`.

## Problema e alternativa

Repetir a mesma aprovação para arquivos irmãos interrompia o trabalho. Uma permissão irrestrita eliminaria revisões de riscos distintos. A árvore do Pi já identifica ancestrais.

## Escolha e consequência

Oferecer concessão delimitada apenas quando elegível. O ramo referencia um registro privado revogável; copiar o JSONL não deve transferir autoridade. O custo é consultar a política e verificar o vínculo a cada operação.

`/permissions` lista as concessões do ramo. `/revoke <id>` revoga uma e `/revoke all` revoga todas. `/reopen <id>` trata uma recusa, não uma concessão: a nova tentativa exige revisão.

**Evidência:** 008, discussão de governança; [registro](../../go/internal/approval/registry.go), [contrato](../../contracts/README.md#governança-e-aprovações).

## Verificação e limite

Rodar `go -C go test -race -count=1 ./internal/approval`. Confirmar caminhos irmãos, links, revogação, retomada e replay. Não extrapolar o resultado de uma sessão para todas.
