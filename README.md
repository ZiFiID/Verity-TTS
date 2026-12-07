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

## Cloudflare session capture with nodriver

101soundboards.com sits behind Cloudflare. `tools/capture_session.py` opens the board in a real browser driven by [nodriver](https://github.com/ultrafunkamsterdam/nodriver), waits for the challenge to pass and exports the session as JSON.

```bash
pip install -r tools/requirements.txt
python tools/capture_session.py
```

The script writes `verity-session.json` with two keys. Set `VERITY_COOKIES` to the `VERITY_COOKIES` array (as a JSON string) and `VERITY_UA` to the `VERITY_UA` value in the environment of the backend.

`cf_clearance` is bound to the IP address and user agent it was issued for. The capture only helps when the backend makes its requests from the same IP address as the machine that ran the script, for example when the backend runs on that machine. A serverless datacenter IP will still be challenged.

## Environment

- `BLOB_READ_WRITE_TOKEN`: Vercel Blob token (temporary storage, only needed for `?json=1`)
- `VERITY_SECRET`: URL signing key (optional)
- `API_KEY`: optional, when set every request must send the header `Authorization: Bearer KEY`
- `VERITY_COOKIES`: JSON array of cookies from the capture script (optional)
- `VERITY_UA`: user agent that matches the captured cookies (optional)
