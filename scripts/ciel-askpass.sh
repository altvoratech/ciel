#!/bin/sh
# Linux integration test. The only sudo invocation is inside a disposable, offline container.
set -eu
cd "$(dirname "$0")/.."
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/.artifacts" "$stage/packages/env/daemon/target/debug" "$stage/packages/coding-agent"
cp .artifacts/ciel-executor .artifacts/ciel-policy "$stage/.artifacts/"
cp packages/env/daemon/target/debug/pi-env "$stage/packages/env/daemon/target/debug/"
cp packages/coding-agent/package.json "$stage/packages/coding-agent/"
cp "$(command -v node)" "$stage/node"
node_modules/.bin/esbuild scripts/ciel-askpass.mjs --bundle --platform=node --format=esm \
  --banner:js='import {createRequire as createTestRequire} from "node:module"; const require = createTestRequire(import.meta.url);' \
  --outfile="$stage/test.mjs"
chmod 755 "$stage"
image=$(docker build -q - <<'DOCKER'
FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends sudo && useradd -m fixture
DOCKER
)
docker run --rm -i --network none --hostname localhost --mount "type=bind,src=$stage,dst=/test,readonly" \
  "$image" sh -eu <<'CONTAINER'
umask 077
cat /proc/sys/kernel/random/uuid > /home/fixture/password
chown fixture /home/fixture/password
printf 'fixture:%s\n' "$(cat /home/fixture/password)" | chpasswd
printf 'fixture ALL=(root) PASSWD: /usr/bin/id -u\n' > /etc/sudoers.d/fixture
cat > /usr/local/bin/askpass <<'HELPER'
#!/bin/sh
touch /home/fixture/asked
cat /home/fixture/password
HELPER
chmod 755 /usr/local/bin/askpass
cd /home/fixture
exec runuser -u fixture -- env CIEL_PACKAGE_DIR=/test/packages/coding-agent \
  SUDO_ASKPASS=/usr/local/bin/askpass /test/node /test/test.mjs
CONTAINER
