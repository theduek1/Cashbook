FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
# Mit Lock-Datei: genau die getesteten Versionen
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server.js backup.js ./
COPY public ./public
RUN mkdir -p /data /backups && chown -R node:node /data /backups /app
USER node
ENV PORT=3000 DB_FILE=/data/data.sqlite BACKUP_DIR=/backups
# Version als Datei im Image (nicht als ENV): beim Neuerstellen eines Containers (Watchtower, NAS-Oberfläche)
# wird die Umgebung des alten Containers übernommen, eine ENV-Version bliebe dann auf dem alten Stand stehen.
ARG APP_VERSION=dev
RUN echo "$APP_VERSION" > /app/VERSION
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/config').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
