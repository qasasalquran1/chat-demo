FROM node:22-alpine
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY server.js ./
COPY assets ./assets
COPY dist ./dist
ENV PORT=8080
ENV DATA_DIR=/tmp/chatdata
RUN mkdir -p /tmp/chatdata/uploads && chmod -R 777 /tmp/chatdata
EXPOSE 8080
CMD ["node", "server.js"]
