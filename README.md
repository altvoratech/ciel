# Ciel

Agente de programação para terminal baseado no [Pi](https://github.com/earendil-works/pi).
O executável `ciel` usa os pacotes deste repositório e um perfil próprio.
Não é necessário instalar o Pi nem a extensão `ciel-pi`.

## Executar a partir do código-fonte

Use Node.js 22.19 ou superior para a CLI. O aplicativo experimental `apps/p4` requer Node.js 26.3.1 ou superior.

```sh
git clone https://github.com/altvoratech/ciel.git
cd ciel
npm ci --ignore-scripts
npm run build
./node_modules/.bin/ciel --version
./node_modules/.bin/ciel
```

O primeiro build baixa os catálogos dos modelos. Para recompilar com os dados
locais, use `npm run build:offline`. No Windows, ou se o npm não tiver criado
o atalho local, use `node packages/coding-agent/dist/bundle/cli.js`.

Para usar o Ciel em outro projeto, adicione o diretório local ao `PATH` da
sessão do terminal, a partir da raiz deste repositório:

```sh
export PATH="$PWD/node_modules/.bin:$PATH"
cd /caminho/do/projeto
ciel
```

Use `/login` para configurar um provedor e `/model` para selecionar o modelo.
O perfil padrão fica em `~/.ciel/agent/`. Consulte a [referência da CLI](packages/coding-agent/README.md)
para escolher outro perfil ou executar em modo não interativo.

## Desenvolvimento

```sh
npm run check
node scripts/ciel-smoke.mjs
```

O segundo comando testa a CLI compilada com um servidor local que simula o modelo.
Com o `PATH` vazio e sem chaves reais, ele verifica o isolamento das credenciais,
a proteção do atualizador, a leitura e escrita de arquivos e a retomada da mesma
sessão pela CLI e pelo RPC.

- [Arquitetura, fases e sincronização](docs/ciel.md)
- [Diretrizes do repositório](AGENTS.md)
- [Documentação original do Pi](README.pi.md) — os instaladores ali são do Pi.

Licença [MIT](LICENSE).
