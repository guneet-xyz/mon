# test/

Manual end-to-end test stack. Spins up postgres + migrator + website + agent
locally via docker compose.

## Run

All mon images run as the non-root `bun` user (UID 1000, GID 1000).

From the **repo root**:

```bash
mkdir -p test/data/config
cp test/config.toml.example test/data/config/config.toml
chmod 644 test/data/config/config.toml
DOCKER_GID=$(stat -c '%g' /var/run/docker.sock) docker compose -f test/compose.yml up --build
```

- Website: http://localhost:5000
- Postgres is only reachable inside the stack (`postgres://mon:mon@postgres:5432/mon`); it publishes no port.
- `test/data/config/config.toml` must be readable by UID 1000 (`0644`). If you omit the file and rely on the website creating an empty config on first run, `test/data/config` must be writable by UID 1000.
- `DOCKER_GID` adds the host `docker` group to the non-root agent container so it can poll `container` tiles over `/var/run/docker.sock` (defaults to `999` if unset). If your host's Docker socket is not group-accessible (for example, `root:root` mode `0660`), point `docker_socket` at a read-only Docker API proxy instead, or set an explicit `user:` override on the `agent` service if required locally.

The website reads `test/data/config/config.toml`. Edit it while the stack runs; the agent picks up its new job list on its next poll, no restart needed.

Stop & wipe:

```bash
docker compose -f test/compose.yml down
docker run --rm -v "$(pwd)/test/data:/d" alpine rm -rf /d/postgres /d/config/config.toml
```

(`docker run` is needed because Postgres chowns its data dir to its own uid.)

## Layout

```
test/
├── compose.yml                                 # the stack
├── config.toml.example                         # starter — copy into data/config/
├── data/                                       # gitignored — bind mounts live here
│   ├── postgres/                               # Postgres data dir (root-owned)
│   └── config/                                 # mounted at /etc/mon
│       └── config.toml                         # active tile config
└── README.md
```

## Agent token

`compose.yml` ships a dev `AGENT_TOKEN`. Its sha256 must equal
`agents.default.token_hash` in `test/data/config/config.toml`. To rotate:

```bash
TOKEN=$(openssl rand -hex 32)
echo "AGENT_TOKEN=$TOKEN"
echo -n "$TOKEN" | sha256sum   # paste into config.toml
```
