FROM dhi.io/node:26.13.1-debian13-dev AS builder
WORKDIR /usr/src/app
COPY . .
RUN npm ci && npm run build

WORKDIR /prod
COPY ./package*.json ./
RUN npm ci --omit=dev

FROM dhi.io/node:26.13.1-debian13
WORKDIR /usr/src/app
COPY --from=builder /prod/node_modules ./node_modules
COPY --from=builder /usr/src/app/dist/ .
COPY --from=builder /usr/src/app/src/openapi.json .
COPY --from=builder /usr/src/app/src/openapi-internal.json .

VOLUME /app/uploads

EXPOSE 8080
CMD ["node", "server.js"]