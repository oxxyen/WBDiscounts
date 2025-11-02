FROM node:18-slim

WORKDIR /usr/src/app
COPY package.json package-lock.json* ./
RUN npm ci --production

COPY . .

ENV NODE_ENV=production
EXPOSE 3000

CMD ["node", "index.js"]
