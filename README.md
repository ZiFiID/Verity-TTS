# Verity-TTS

TTS API backend for the Verity voice (101soundboards.com). It returns an mp3 file directly in the response.

## Usage

```bash
curl -X POST https://verity-tts-api.vercel.app/tts \
  -H "Content-Type: application/json" \
  -d '{"text":"Hello there [laugh] that was funny","language":"en","speed":1}' \
  -o verity.mp3
```

Add `?json=1` to get a permanent link instead of the file itself. The result is stored in Firebase and has no expiry:

```bash
curl -X POST "https://verity-tts-api.vercel.app/tts?json=1" \
  -H "Content-Type: application/json" \
  -d '{"text":"[ssigh] fine"}'
```

The mp3 from the source is delivered as it is, without any conversion.

Options: `hedge=1..3` (extra copies of a phrase on the same proxy, default 1; each copy counts against the site limit, an extra copy is sent only when the first is not ready after 12 seconds), `fresh=1` (skip the stored copy and regenerate), `cache=0` (store under a random id).

## Proxy rotation

The site allows 15 cloned voice phrases per 10 minutes per IP. Every request goes through one of the saved proxies; the server's own IP is never used.

- A proxy that hits the limit is marked in Firebase (`verity/px`, a single small write) and the same request immediately continues on another proxy. All instances see the mark within 8 seconds.
- A proxy that fails (connection, auth, Cloudflare) is paused for 5 minutes and skipped.
- Proxies with a valid Cloudflare session are preferred, and load is spread to the least used one so limits are hit less often.
- Each proxy has its own session (`verity/sess/<id>`). Polling a pending job always stays on the proxy that queued it (`px` in `poll_url`).
- When every proxy is limited the API answers `429 rate_limited` with a `Retry-After` header. Stored phrases are not affected.
- `GET /tts?limits=1` shows how many proxies are ready, limited and paused.

Add proxies on the `/solve` page (Add proxies, one per line). `GET /tts?warm=1` refreshes the session of every proxy and sign in one new proxy per call (`boot=1..3`); `.github/workflows/warm.yml` calls it on a 5 minute schedule.

Expression tags: `[laugh] [sigh] [questioning] [disapproval] [agreement] [surprised] [shocked] [amazed] [startled] [wondering] [curious] [eager] [doubtful]`, or use the emoji directly. Supported languages and speeds are listed at `GET /`.

## Storage

Nothing is stored on Vercel. Every result is saved in the Firebase Realtime Database under `tts/<id>`: brotli (quality 4), encoded with basE91 so it is valid JSON text. `GET /f?id=<id>` fetches, decodes and decompresses it, checks the SHA-256 and sends the original file byte for byte. The id is a hash of text, language and speed, so asking for the same phrase again returns the stored file immediately without calling 101soundboards.

The Cloudflare sessions and the proxy list are kept in Firebase too, encrypted with AES-256-GCM using `VERITY_SECRET` (or `VERITY_ADMIN_KEY` when it is not set). The limit state (`verity/px`) only holds timestamps per hashed proxy id.

## Completing the Cloudflare challenge on the server

101soundboards.com sits behind Cloudflare. When a proxy needs a challenge that the server browser cannot pass by itself, select it on the interactive page:

```
https://verity-tts-api.vercel.app/solve?key=YOUR_ADMIN_KEY
```

The page shows a live view of the server browser. Tap the screenshot to click, use the text box and Enter to type, and press Save session once the status line reads `Cloudflare: cleared`. The session is saved per proxy and loaded automatically.

The challenge is bound to the proxy's IP address, which is the address `cf_clearance` belongs to.

## Environment

- `VERITY_ADMIN_KEY`: access key for the `/solve` page, the page is disabled when it is not set
- `VERITY_SECRET`: encryption key for the stored sessions and proxies (optional, falls back to `VERITY_ADMIN_KEY`)
- `FIREBASE_DB_URL`: Realtime Database URL (default: bot-database-8e9a2-default-rtdb)
- `FIREBASE_AUTH`: database secret or token, only needed once the database rules are locked (optional)
- `API_KEY`: optional, when set every request must send the header `Authorization: Bearer KEY`
- `VERITY_COOKIES`: JSON array of cookies to preload (optional)
- `VERITY_UA`: user agent that matches the preloaded cookies (optional)
