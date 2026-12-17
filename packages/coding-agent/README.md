# Ciel CLI

Siga os [primeiros passos](../../README.md#primeiros-passos) e execute
`./.artifacts/ciel` na raiz do checkout. Os exemplos abaixo usam o
[comando `ciel` no `PATH`](../../README.md#usar-ciel-de-qualquer-diretório).
Para iniciar a interface TypeScript diretamente, use
`node packages/coding-agent/dist/bundle/cli.js`.

```sh
ciel --help
ciel auth login openai
ciel --list-models
ciel -p "Resuma o README deste projeto"
ciel --continue
ciel --agent-dir ~/perfis/trabalho
```

## Perfil

| Recurso | Padrão | Substituição, por precedência |
| --- | --- | --- |
| Perfil global | `~/.ciel/agent/` | `--agent-dir`, `CIEL_CODING_AGENT_DIR` |
| Sessões | `sessions/` no perfil, separadas por projeto | `--session-dir`, `CIEL_CODING_AGENT_SESSION_DIR`, `sessionDir` |
| Configuração local | `.ciel/settings.json` | `--approve` ou `--no-approve` controla a confiança no projeto |

O perfil contém `auth.json`, `models.json`, `settings.json`, temas e extensões.
O Ciel não importa `~/.pi` nem `.pi` do projeto automaticamente. Variáveis de
provedores como `OPENAI_API_KEY`, arquivos `AGENTS.md` e skills em `.agents/`
continuam disponíveis conforme as regras de cada recurso.

`CIEL_OFFLINE=1` ou `--offline` desativa a rede de inicialização. Uma solicitação
ao modelo ainda usa o endpoint do provedor selecionado.

Para ativar Google AI Ultra, registre um cliente OAuth de aplicativo desktop
para o Ciel e configure `CIEL_GOOGLE_AI_ULTRA_CLIENT_ID` e
`CIEL_GOOGLE_AI_ULTRA_CLIENT_SECRET`. O provedor só é registrado com o par
completo. O provedor Google via `GEMINI_API_KEY` é independente.

## Atualização

Atualize o checkout do Ciel e execute `npm ci --ignore-scripts`, `npm run build`
e `make build` na raiz. Se usa o mapa ou o executor nativo, substitua o último
comando por `make build-executor`. Reabra `ciel` para carregar a nova versão.

Sem `CIEL_VERSION_URL`, não há consulta de versão e `ciel update --self`
mostra as instruções de atualização. `ciel update --extensions` e
`ciel update --models` têm destinos próprios.

Para integrações, consulte [SDK](docs/sdk.md), [RPC](docs/rpc.md) e
[extensões](docs/extensions.md). Nos exemplos herdados do Pi, substitua o
executável `pi` por `ciel` e a pasta de perfil `.pi` por `.ciel`. Os imports
`@earendil-works/*` e o campo `pi` dos manifestos de extensão são os originais.
