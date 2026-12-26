# Deployment (plain Node, no Docker)

## Build & install (on the server)

    git clone https://github.com/marvin-fritz/mcp-fc.git /opt/mcp-fc
    cd /opt/mcp-fc
    npm ci
    npm run build

Updates later (on kvm12996 via the shared deploy tool, see Finanz-Copilot/ops/fc-deploy):

    fc-deploy mcp-fc            # on the server, or `bin/fc-deploy mcp-fc` from the workspace

This runs `update.sh`: `npm ci` only when `package-lock.json` changed, build into
`dist.new` and swap with `dist` (previous build kept in `dist.prev`),
`ensure-indexes`, restart, `/healthz` check. Rollback: `fc-deploy rollback mcp-fc`.
Without fc-deploy: `sudo bash /opt/mcp-fc/update.sh` (pulls `origin main` itself).

## Configure

Create `/opt/mcp-fc/.env` from `.env.example`. Generate keys with:

    openssl rand -hex 32

The server binds to `127.0.0.1` by default (`MCP_HOST`); nginx proxies the public domain to it. Set `MCP_HOST=0.0.0.0` only when running without a reverse proxy.

Entry format: `MCP_API_KEYS=<name>:<key>=read` (comma-separated for multiple agents;
scopes: `read`, later `write`).

For claude.ai connector support additionally set in `.env`:

    MCP_PUBLIC_URL=https://mcp.odango.eu
    MCP_PUBLIC_URL_ALIASES=https://mcp.finanz-copilot.de
    MCP_JWT_SECRET=$(openssl rand -hex 32)

`MCP_PUBLIC_URL_ALIASES` is optional, see "Second address" below. No comments behind
values in `.env`: systemd takes them as part of the value.

Then update the nginx vhost (adds /.well-known, /authorize, /oauth/login,
/token, /register, /revoke) and restart:

    sudo cp deploy/nginx-mcp.odango.eu.conf /etc/nginx/sites-available/mcp.odango.eu
    sudo nginx -t && sudo systemctl reload nginx
    sudo systemctl restart mcp-fc

claude.ai → Settings → Connectors → Add custom connector →
`https://mcp.odango.eu/mcp` → sign in with an odango.eu account.

## One-time DB preparation

    npm run ensure-indexes   # news full-text index + newsGeo indexes

Re-run after deploying versions with schema/index changes.

The geolocation agent needs a write key:

    MCP_API_KEYS=agent1:<key>=read,geoagent:<key2>=read+write

## systemd

    sudo cp deploy/mcp-fc.service /etc/systemd/system/
    sudo systemctl daemon-reload
    sudo systemctl enable --now mcp-fc
    curl -s localhost:8814/healthz   # → {"ok":true,"db":"up"}

## Reverse proxy (nginx)

Ready-made vhost: `deploy/nginx-mcp.odango.eu.conf` — exposes only
`POST /mcp` and `GET /healthz`. The server is stateless — you can run several
instances behind the proxy for scale-out.

    sudo cp deploy/nginx-mcp.odango.eu.conf /etc/nginx/sites-available/mcp.odango.eu
    sudo ln -s /etc/nginx/sites-available/mcp.odango.eu /etc/nginx/sites-enabled/
    sudo nginx -t && sudo systemctl reload nginx
    sudo certbot --nginx -d mcp.odango.eu   # needs the DNS A record first

The file is for the first setup only: copying it again removes the TLS block, so run
certbot afterwards. On the shared server the page comes from the workspace repo
(`ops/nginx/mcp.odango.eu`, installed by `ops/odango-umzug`).

### Second address (mcp.finanz-copilot.de)

The server also answers at its previous address, so existing connections keep
working without a new sign-in. The vhost (`deploy/nginx-mcp.finanz-copilot.de.conf`)
stays enabled with its own certificate, and the address is listed in `.env`
(comma-separated for more than one):

    MCP_PUBLIC_URL=https://mcp.odango.eu
    MCP_PUBLIC_URL_ALIASES=https://mcp.finanz-copilot.de

- OAuth metadata, the issuer of new tokens and the `WWW-Authenticate` header
  follow the `Host` of the request, so nginx must pass `Host $host`. A host that
  is not configured gets the main address (`MCP_PUBLIC_URL`).
- Access tokens of all configured addresses are accepted at every address, and a
  refresh token works at each of them. Clients, codes and refresh tokens are shared.
- Do not redirect the old address to the new one: MCP clients require the
  metadata to name the address they connect to.
- The OAuth rate limits count per IP and address, failed logins across all addresses.
- Switching the main address on a running server: deploy this version first with
  `.env` unchanged, then set both values together, restart, and check
  `/.well-known/oauth-protected-resource` at both addresses.
- Removing an address from the list invalidates its access tokens at once.
- Versions without `MCP_PUBLIC_URL_ALIASES` know only `MCP_PUBLIC_URL`. Before a
  rollback to one of them, set it back to `https://mcp.finanz-copilot.de`.

## Agent configuration

MCP endpoint: `https://<host>/mcp`, transport: streamable-http,
header: `Authorization: Bearer <key>`.
