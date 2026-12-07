# Verity-TTS

TTS API backend for the Verity voice (101soundboards.com). It returns an mp4 file directly in the response.

## Usage

```bash
curl -X POST https://verity-tts-api.vercel.app/tts \
  -H "Content-Type: application/json" \
  -d '{"text":"Hello there [laugh] that was funny","language":"en","speed":1}' \
  -o verity.mp4
```

Need a temporary download link instead of the file itself? Add `?json=1`. The response contains a `url` that is valid for 30 seconds.

```bash
curl -X POST "https://verity-tts-api.vercel.app/tts?json=1" \
  -H "Content-Type: application/json" \
  -d '{"text":"[sigh] fine"}'
```

Expression tags: `[laugh] [sigh] [questioning] [disapproval] [agreement] [surprised] [shocked] [amazed] [startled] [wondering] [curious] [eager] [doubtful]`, or use the emoji directly. Supported languages and speeds are listed at `GET /`.

## Completing the Cloudflare challenge on the server

101soundboards.com sits behind Cloudflare. When the server browser is challenged, open the interactive page:

```
https://verity-tts-api.vercel.app/solve?key=YOUR_ADMIN_KEY
```

The page shows a live view of the server browser. Tap the screenshot to click, use the text box and Enter to type, and press Save session once the status line reads `Cloudflare: cleared`. The session is stored in Vercel Blob and loaded automatically by the next server browser. The page also saves it by itself once the challenge is cleared.

The challenge is solved from the server's own IP address, which is the address `cf_clearance` is bound to. Vercel does not guarantee that every instance uses the same outbound IP, so a saved session can stop working after the platform moves the function.

## Environment

- `BLOB_READ_WRITE_TOKEN`: Vercel Blob token (temporary files and the saved session)
- `VERITY_ADMIN_KEY`: access key for the `/solve` page, the page is disabled when it is not set
- `VERITY_SECRET`: URL signing key (optional)
- `API_KEY`: optional, when set every request must send the header `Authorization: Bearer KEY`
- `VERITY_COOKIES`: JSON array of cookies to preload (optional)
- `VERITY_UA`: user agent that matches the preloaded cookies (optional)
