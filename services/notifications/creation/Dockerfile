FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
WORKDIR /app
COPY packages/a2ui packages/a2ui
COPY packages/pet-history.sql packages/pet-history.sql
COPY platforms/core platforms/core
COPY platforms/feishu platforms/feishu
COPY services/feedback/ai/arrival.mjs services/feedback/ai/pet-history.mjs services/feedback/ai/new-user-drag.mjs services/feedback/ai/production-data.mjs services/feedback/ai/
COPY services/notifications services/notifications
RUN for dir in packages/a2ui platforms/feishu services/notifications; do npm --prefix "$dir" ci --ignore-scripts --omit=dev --install-links --no-fund --no-audit || exit 1; done
USER 65532:65532
ENTRYPOINT ["node","services/notifications/creation/main.mjs","/run/creation.json"]
