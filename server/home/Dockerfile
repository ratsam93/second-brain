FROM node:24-alpine
WORKDIR /app
# version is missing until deploy.mjs ran once.
COPY package.json version* ./
COPY migrations migrations
COPY src src
COPY home/main.js home/
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
CMD ["node", "home/main.js"]
