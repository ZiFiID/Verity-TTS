# Verity-TTS

TTS API backend for the Verity voice (101soundboards.com). It returns an mp3 file directly in the response.

## Usage

```bash
curl -X POST https://your-tts-api.vercel.app/tts \
  -H "Content-Type: application/json" \
  -d '{"text":"Hello there [laugh] that was funny","language":"en","speed":1}' \
  -o verity.mp3
```

Add `?json=1` to get a permanent link instead of the file itself. The result is stored in Firebase and has no expiry:

```bash
curl -X POST "https://your-tts-api.vercel.app/tts?json=1" \
  -H "Content-Type: application/json" \
  -d '{"text":"[ssigh] fine"}'
```

The mp3 from the source is delivered as it is, without any conversion.

Options: `hedge=1..3` (extra copies of a phrase on the same proxy, default 1; each copy counts against the site limit, an extra copy is sent only when the first is not ready after 12 seconds), `fresh=1` (skip the stored copy and regenerate), `cache=0` (store under a random id).

## Proxy rotation

Every request goes through one of the saved proxies; the server's own IP is never used.

- A proxy that hits the limit is marked in Firebase (`verity/px`, a single small write) and the same request immediately continues on another proxy. All instances see the mark within 8 seconds.
- A proxy that fails (connection, auth, Cloudflare) is paused for 5 minutes and skipped.
- Proxies with a valid Cloudflare session are preferred, and load is spread to the least used one so limits are hit less often.
- Each proxy has its own session (`verity/sess/<id>`). Polling a pending job always stays on the proxy that queued it (`px` in `poll_url`).
- When every proxy is limited the API answers `429 rate_limited` with a `Retry-After` header. Stored phrases are not affected.
- `GET /tts?limits=1` shows how many proxies are ready, limited and paused.

`GET /tts?warm=1` refreshes the session of every proxy and sign in one new proxy per call (`boot=1..3`); `.github/workflows/warm.yml` calls it on a 5 minute schedule.

Expression tags: `[laugh] [sigh] [questioning] [disapproval] [agreement] [surprised] [shocked] [amazed] [startled] [wondering] [curious] [eager] [doubtful]`, or use the emoji directly. Supported languages and speeds are listed at `GET /`.

## Speed

- `race=1..5` (default 3): number of proxies tried at the same time while the phrase is being queued. Two start immediately, another one every second while there are fewer than `race` running. The first one that gets a phrase id wins and the rest are cancelled. A lane that is still unfinished after 5.5 seconds is dropped and its proxy is paused for 10 minutes.
- Free proxies that answer fast are remembered (`f`/`r` in `verity/px`) and preferred for the next 15 minutes, fastest first. The 5 minute warm-up now samples only proxies that are not paused and measures their round trip.
- Free proxy timeouts are 4.5 s for JSON and 9 s for the audio file; a failing free proxy is not retried on the same lane.
- The audio file is also requested directly when its url is absolute; whichever answers first is used.
- Stored copies of the plain and the effect version are read at the same time. With effects, the original is stored in the background and only the final file is awaited for `json=1`.
- Every response carries a `Server-Timing` header (`cache`, `queue`, `synth`, `download`, `fx`, `save`, `total`); `json=1` also returns `stages` with the same numbers (`lanes` = how many proxies were tried).

## Storage

Nothing is stored on Vercel. Every result is saved in the Firebase Realtime Database under `tts/<id>`: brotli (quality 4), encoded with basE91 so it is valid JSON text. `GET /f?id=<id>` fetches, decodes and decompresses it, checks the SHA-256 and sends the original file byte for byte. The id is a hash of text, language and speed, so asking for the same phrase again returns the stored file immediately without calling 101soundboards.

The Cloudflare sessions and the proxy list are kept in Firebase too, encrypted with AES-256-GCM using `VERITY_SECRET` (or `VERITY_ADMIN_KEY` when it is not set). The limit state (`verity/px`) only holds timestamps per hashed proxy id.

## Environment

- `VERITY_ADMIN_KEY`: access key for `/api/diag`, `/api/peek` and `/api/probe`
- `VERITY_SECRET`: encryption key for the stored sessions and proxies (optional, falls back to `VERITY_ADMIN_KEY`)
- `FIREBASE_DB_URL`: Realtime Database URL (default: bot-database-8e9a2-default-rtdb)
- `FIREBASE_AUTH`: database secret or token, only needed once the database rules are locked (optional)
- `API_KEY`: optional, when set every request must send the header `Authorization: Bearer KEY`
- `VERITY_COOKIES`: JSON array of cookies to preload (optional)
- `VERITY_UA`: user agent that matches the preloaded cookies (optional)

## Pitch/tempo/volume curves & cut

```bash
curl "https://your-tts-api.vercel.app/tts?text=Halo%20semua&pitch=0:0,1:-10,end:10&json=1"
curl -X POST https://your-tts-api.vercel.app/tts -H "Content-Type: application/json" \
  -d '{"text":"Halo semua","pitch_curve":[[0,0],[1,-10,"step"],["end",10,"smooth"]],"cut":"1.2-1.5","volume_curve":"0:1,end:0.3"}' -o out.mp3
```

- `pitch_curve` / `tempo_curve` / `volume_curve`: keyframes `time:value[:ease]`
- time: `1.5`, `1500ms`, `50%`, `start`, `end`, `end-1`
- `ease`: `linear` (default), `step`, `smooth`, `ease_in`, `ease_out`
- `cut`: remove ranges (`1-2,end-0.5-end`), `keep`: keep only ranges (`0.5-3`)
- `formant=1`: keep voice character while pitching
