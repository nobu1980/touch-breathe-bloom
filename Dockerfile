# Touch, Breathe, Bloom — Northflank Sandbox deployment
# SDK 3.5.0 needs linux-x64 + glibc >= 2.35, so Debian bookworm
# (glibc 2.36), never Alpine/musl. Node 20 per package engines.
FROM node:20-bookworm-slim

ENV NODE_ENV=production
WORKDIR /app

# Dependencies first (layer cache). SDK version is pinned exactly
# (3.5.0) in package.json. --ignore-scripts: the SDK ships no
# install scripts (verified in review); keep it that way.
COPY package.json ./
RUN npm install --omit=dev --ignore-scripts --no-audit --no-fund \
 && rm -rf node_modules/@smartspectra/node-sdk-darwin-arm64 \
           node_modules/@smartspectra/node-sdk-linux-arm64 \
           node_modules/@smartspectra/node-sdk-win32-x64 \
 && npm cache clean --force

COPY server.cjs ./
COPY public ./public

# No secrets in the image. PHYSIOLOGY_API_KEY is optional at runtime
# (the page's key field is the primary path); never bake it in.
USER node
EXPOSE 8787
# Northflank injects PORT; server.cjs reads process.env.PORT.
CMD ["node", "server.cjs"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
