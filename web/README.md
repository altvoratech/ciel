# Webchat do Ciel

Após [compilar o Ciel](../README.md#primeiros-passos), rode na raiz:

```sh
npm --prefix web ci --ignore-scripts
make build-web
.artifacts/ciel-server
```

Abra diretamente a URL `http://127.0.0.1:…` impressa pelo servidor. Trocar
`127.0.0.1` por `localhost` ou seguir um link de outro site pode resultar em
`403 origem inválida`. Consulte os [limites de acesso local](../.github/SECURITY.md#servidor-local).

O servidor Go serve o React e a [API HTTP/SSE](contract/routes.md) na mesma
origem. Para desenvolver, rode `npm --prefix web run build -- --watch`
em outro terminal. `make test-web` verifica os tipos, os componentes, o
replay das 17 capturas e a integração com o runtime compilado.

Cada conversa tem um diretório de trabalho. O servidor descobre também as
sessões do terminal da pasta de lançamento. O perfil guarda a associação
entre chat, pasta e sessão em `web.sqlite`. As mensagens, o modo e o modelo
continuam no JSONL que `ciel --resume` abre. O servidor detecta alterações
entre turnos; use uma interface de cada vez para escrever na mesma sessão.

O autor recebe os deltas e pode interromper o turno. Fechar o fluxo do autor
cancela a execução e invalida a aprovação pendente. O painel de execução
acompanha eventos em memória e recomeça quando o servidor reinicia.
