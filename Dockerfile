# ──────────────── BUILD STAGE ────────────────
FROM node:20-slim AS build

WORKDIR /app

# evita o puppeteer baixar chromium no build
ENV PUPPETEER_SKIP_DOWNLOAD=true

# instala OpenSSL para prisma
RUN apt-get update && apt-get install -y openssl && rm -rf /var/lib/apt/lists/*

# copia package.json primeiro
COPY package*.json ./

# copia schema antes do npm install
COPY prisma ./prisma

RUN npm install

RUN npx prisma generate

# copia tudo
COPY . .

RUN npm run build

# ----------------------------
# FINAL
# ----------------------------
FROM node:20-slim

WORKDIR /app

# Chromium para o whatsapp-web.js
RUN apt-get update && apt-get install -y \
  chromium \
  ca-certificates \
  openssl \
  libasound2 \
  libatk1.0-0 \
  libatk-bridge2.0-0 \
  libc6 \
  libcairo2 \
  libcups2 \
  libdbus-1-3 \
  libexpat1 \
  libfontconfig1 \
  libgbm1 \
  libglib2.0-0 \
  libgtk-3-0 \
  libnspr4 \
  libnss3 \
  libpango-1.0-0 \
  libx11-6 \
  libxcb1 \
  libxcomposite1 \
  libxdamage1 \
  libxext6 \
  libxfixes3 \
  libxrandr2 \
  wget \
  --no-install-recommends && \
  rm -rf /var/lib/apt/lists/*

# Chromium path para whatsapp-web.js
ENV CHROME_PATH=/usr/bin/chromium
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium
ENV PUPPETEER_SKIP_DOWNLOAD=true

# copia arquivos da build
COPY --from=build /app/dist ./dist
COPY package*.json ./
COPY prisma ./prisma

RUN npm install --omit=dev

EXPOSE 3002

CMD ["sh", "-c", "./node_modules/.bin/prisma db push --skip-generate && node dist/server.js"]
