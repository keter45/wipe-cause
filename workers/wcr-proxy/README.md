# Wipe Cause — Warcraft Recorder Cloud CORS Proxy

Proxy mínimo e stateless em Cloudflare Workers para a versão web do Wipe Cause acessar a API de nuvem do [Warcraft Recorder](https://warcraftrecorder.com).

## Por que existe

`https://api.warcraftrecorder.com` só libera CORS (`Access-Control-Allow-Origin`) para `https://warcraftrecorder.com`, bloqueando chamadas feitas pelo navegador em `https://keter45.github.io`.

Os vídeos em si (`signedVideoKey`, links assinados do R2) tocam direto na tag `<video>` sem CORS. Apenas as duas consultas JSON precisam do proxy:

- `GET /api/user/affiliations`
- `GET /api/guild/:guild/video`

O Worker não armazena nem registra credenciais — apenas repassa o cabeçalho `Authorization: Basic ...` para `api.warcraftrecorder.com` e faz streaming da resposta com os cabeçalhos CORS liberados para as origens em `ALLOWED_ORIGINS`.

## Publicar no Cloudflare Workers

1. Faça login no Wrangler (ou use `CLOUDFLARE_API_TOKEN`):
   ```bash
   npx wrangler login
   ```
2. Publique o Worker a partir desta pasta:
   ```bash
   cd workers/wcr-proxy
   npx wrangler deploy
   ```
3. Copie a URL publicada (ex.: `https://wipe-cause-wcr-proxy.<subdominio>.workers.dev`) e configure no GitHub Actions como variável do repositório (`Settings → Secrets and variables → Actions → Variables`):
   - Nome: `VITE_WCR_CLOUD_API`
   - Valor: `https://wipe-cause-wcr-proxy.<subdominio>.workers.dev`
   (Ou descomente `VITE_WCR_CLOUD_API` em `.env.web`.)

## Desenvolvimento local

No `npm run dev:web`, o próprio Vite faz o proxy em `/__wcr_cloud/api` — não é preciso rodar o Worker localmente.
