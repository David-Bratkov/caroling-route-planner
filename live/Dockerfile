# Everything comes from one commit of the public repo. No packages are installed.
# Base pinned by digest: node 22.23.5-alpine.
FROM node:22.23.5-alpine@sha256:4e5e4d771c83a7427bf92fa7706b43a3bb0e0374ff2583319a4af2e46e05e694 AS build
ARG COMMIT
RUN echo "$COMMIT" | grep -Eq '^[0-9a-f]{40}$' \
 && node -e "fetch('https://codeload.github.com/David-Bratkov/caroling-route-planner/tar.gz/'+process.argv[1]).then(async(r)=>{if(!r.ok)throw new Error(r.status);require('fs').writeFileSync('/tmp/src.tgz',Buffer.from(await r.arrayBuffer()))})" "$COMMIT" \
 && mkdir /src /out && tar -xzf /tmp/src.tgz -C /src --strip-components=1 \
 && node /src/live/build.mjs /src /out

FROM node:22.23.5-alpine@sha256:4e5e4d771c83a7427bf92fa7706b43a3bb0e0374ff2583319a4af2e46e05e694
RUN mkdir /state && chown node:node /state
WORKDIR /app
COPY --from=build /out/ ./
USER node
ENV HOST=0.0.0.0 PORT=8091 STATE_FILE=/state/last.json
EXPOSE 8091
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8091/live/health').then((r)=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "--max-old-space-size=64", "server.mjs"]
