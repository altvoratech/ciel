<p align="center">
  <img src="docs/ciel.svg" alt="Ciel" width="100%">
</p>

<p align="center">
  <strong>Agente de programação para o terminal</strong><br>
  Explore o código, edite arquivos e rode comandos na mesma conversa.
</p>

<p align="center">
  <a href="#primeiros-passos">Primeiros passos</a> ·
  <a href="#comandos">Comandos</a> ·
  <a href="TESTING.md">Testes</a> ·
  <a href="docs/ciel.md">Arquitetura</a> ·
  <a href="TODO.md">Roadmap</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

O **Ciel** é um fork independente do [Pi](https://github.com/earendil-works/pi).
Você pode começar uma conversa no terminal, retomá-la em um script e acompanhar
os eventos em tempo real. A CLI funciona sem servidor HTTP e sem instalar o Pi.

## Primeiros passos

Você precisa de **Go 1.27.5+**, **Node.js 22.19+**, npm e GNU Make.
O primeiro build baixa os catálogos de modelos.

```sh
git clone https://github.com/altvoratech/ciel.git
cd ciel
npm ci --ignore-scripts
npm run build
make build
export PATH="$PWD/.artifacts:$PATH"
ciel
```

O `export` vale para o terminal atual. Para abrir direto da raiz, use `./.artifacts/ciel`.

1. Digite `/login` para conectar seu provedor.
2. Abra `/model` e escolha um modelo disponível para sua conta.
3. Pressione **Ctrl+S** para usá-lo por padrão nas próximas conversas.

Para escolher um modelo só nesta execução, use, por exemplo,
`ciel --model google/gemini-2.5-flash`. Ao retomar uma conversa, o Ciel recupera
o modelo dela. Use `--continue --model provedor/id` para escolher outro.

## Comandos

| Quero… | Comando |
| --- | --- |
| Abrir o terminal interativo | `ciel` |
| Escolher uma conversa anterior | `ciel --resume` |
| Retomar a última conversa do projeto | `ciel --continue` |
| Consultar a sessão salva sem chamar o modelo | `ciel state --continue` |
| Fazer uma consulta sem salvar a conversa | `ciel prompt --no-session "Explique o Makefile"` |
| Acompanhar eventos em JSONL | `ciel prompt --continue --json "Mostre os testes relevantes"` |

### Uma conversa em vários comandos

```sh
ciel prompt "Leia o README" "Qual é o caminho de entrada da CLI?"
ciel state --continue
ciel --continue
```

Cada mensagem entre aspas em `prompt` é um turno. O segundo turno recebe o
contexto do primeiro. Depois, `state --continue` mostra o estado em JSON e
`ciel --continue` abre a mesma conversa no terminal.

Passe as opções antes das mensagens. O prazo padrão é de cinco minutos por
turno. Ajuste com `--timeout 10m` ou pressione **Ctrl+C** para cancelar a
execução e descartar os turnos restantes.

### Onde ficam os dados

| Recurso | Caminho padrão |
| --- | --- |
| Credenciais | `~/.ciel/agent/auth.json` |
| Preferências e modelos | `~/.ciel/agent/settings.json` e `models.json` |
| Conversas por projeto | `~/.ciel/agent/sessions/` |
| Preferências do projeto | `.ciel/settings.json` |

O perfil é próprio. O Ciel não importa automaticamente as credenciais do Pi.
Veja [configuração e provedores](packages/coding-agent/README.md) e
[permissões de execução](SECURITY.md).

## Como funciona hoje

**Go** inicia o terminal e controla `state` e `prompt` pelo protocolo RPC.
**TypeScript** fornece a interface interativa, os provedores, as ferramentas
e a gravação das conversas. O executor **Rust** já participa dos testes de
leitura; a CLI ainda lê arquivos pelo Node.js.

O `ciel-server` é opcional. Por enquanto, escuta apenas em `127.0.0.1`,
imprime a URL local e responde a `GET /healthz`. O webchat e as aprovações
estão no [plano de migração](TODO.md).

## Desenvolvimento

```sh
npm run build:offline    # Recompila o TypeScript com os catálogos locais
make test-integration    # Compila o Go e simula uma conversa com ferramentas
make verify              # Verifica Go, TypeScript e Rust
make coverage            # Mede testes Go e execução da CLI separadamente
```

O teste de integração usa um provedor local e um perfil temporário.
Para preparar o ambiente Rust, reproduzir falhas ou ler os relatórios,
consulte o [guia de testes](TESTING.md).

[Contribuição](CONTRIBUTING.md) · [Contratos](contracts/README.md) · [Licença MIT](LICENSE)
