# Student PWA: Next.js static export plus the Workbox service worker, built here and copied as plain files.
FROM node:22-alpine AS student-pwa
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
COPY Frontend/student-pwa/package*.json ./
RUN npm ci
COPY Frontend/student-pwa ./
RUN npm run build

# Teacher Dashboard: Next.js static export with basePath /teacher, built the same way.
FROM node:22-alpine AS teacher-dashboard
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
COPY Frontend/teacher-dashboard/package*.json ./
RUN npm ci
COPY Frontend/teacher-dashboard ./
RUN npm run build

# Backend: NestJS (TypeScript) compiled to dist/.
FROM node:22-alpine AS backend
WORKDIR /app
COPY Backend/package*.json ./
RUN npm ci
COPY Backend/tsconfig.json Backend/tsconfig.build.json ./
COPY Backend/src ./src
RUN npm run build

FROM node:22-alpine

WORKDIR /app/Backend

COPY Backend/package*.json ./
RUN npm ci --omit=dev

COPY --from=backend /app/dist ./dist
COPY --from=teacher-dashboard /app/out ../Frontend/teacher-dashboard/out
COPY --from=student-pwa /app/out ../Frontend/student-pwa/out

ENV NODE_ENV=production
EXPOSE 3000

CMD ["npm", "start"]
