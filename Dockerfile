# syntax=docker/dockerfile:1

FROM node:18-alpine AS base
WORKDIR /app
ENV NODE_ENV=production

# Install only production deps using layer caching
COPY package.json ./
RUN npm install --omit=dev

# Copy app source
COPY . .

# Expose runtime port (Render/Railway set PORT env var automatically)
EXPOSE 3000

# Start the server
CMD ["node", "server.js"]


