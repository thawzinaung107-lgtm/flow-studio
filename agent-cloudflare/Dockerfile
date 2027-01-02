FROM node:22-slim

WORKDIR /app
COPY container/ ./

ENV NODE_ENV=production \
    PORT=8080

EXPOSE 8080

CMD ["node", "server.mjs"]
