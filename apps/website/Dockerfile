FROM oven/bun:1 AS build

COPY package.json /src/package.json
COPY bun.lock /src/bun.lock
COPY apps/agent/package.json /src/apps/agent/package.json
COPY apps/website/package.json /src/apps/website/package.json
COPY apps/docs/package.json /src/apps/docs/package.json
COPY packages/config/package.json /src/packages/config/package.json
COPY packages/contracts/package.json /src/packages/contracts/package.json
COPY packages/db/package.json /src/packages/db/package.json
COPY packages/test-utils/package.json /src/packages/test-utils/package.json
COPY patches /src/patches

WORKDIR /src
RUN bun install --frozen-lockfile
COPY . /src
WORKDIR /src/apps/website
RUN SKIP_ENV_VALIDATION=1 bun run build

FROM oven/bun:1

RUN mkdir -p /app/apps/website/.next/cache /etc/mon \
  && chown -R bun:bun /app /etc/mon
COPY --from=build --chown=bun:bun /src/apps/website/.next/standalone /app
COPY --from=build --chown=bun:bun /src/apps/website/.next/static /app/apps/website/.next/static
# COPY --from=build --chown=bun:bun /src/apps/website/public /app/apps/website/public

EXPOSE 3000
WORKDIR /app
USER bun
ENTRYPOINT [ "bun", "run", "apps/website/server.js" ]
