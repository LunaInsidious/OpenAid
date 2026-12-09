# One image for every OpenAid process (Mock Government, API, worker, web UI, ledger clock).
FROM node:22-bookworm-slim
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY apps/mock-gov/package.json apps/mock-gov/
COPY apps/web/package.json apps/web/
COPY packages/xrpl/package.json packages/xrpl/
RUN pnpm install --frozen-lockfile
COPY . .
COPY infra/docker/app.env .env
# The browser talks to the API and Mock Government through the ports compose publishes on the host.
RUN pnpm --filter @openaid/web -s build
CMD ["infra/docker/start.sh"]
