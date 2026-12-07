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

## Environment

- `BLOB_READ_WRITE_TOKEN`: Vercel Blob token (temporary storage, only needed for `?json=1`)
- `VERITY_SECRET`: URL signing key (optional)
- `API_KEY`: optional, when set every request must send the header `Authorization: Bearer KEY`
