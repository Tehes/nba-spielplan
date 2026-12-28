FROM denoland/deno:2.9.8
WORKDIR /app
COPY container.js deno.lock ./
USER deno
RUN deno cache --node-modules-dir=none --frozen-lockfile container.js
CMD ["run", "--cached-only", "--node-modules-dir=none", "--frozen-lockfile", "--allow-read", "--allow-env", "--allow-ffi", "--allow-net", "container.js"]
