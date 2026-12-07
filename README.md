# Verity-TTS

API backend TTS suara Verity (101soundboards.com), hasil mp4 lewat URL sementara 30 detik.

## Pakai

```bash
curl -X POST https://DOMAIN/tts -H "Content-Type: application/json" -d '{"text":"Hello there [laugh] that was funny","language":"en","speed":1}'

curl -L -o verity.mp4 "URL_DARI_RESPON"

curl -X POST "https://DOMAIN/tts?raw=1" -H "Content-Type: application/json" -d '{"text":"[sigh] fine"}' -o verity.mp4
```

Tag ekspresi: `[laugh] [sigh] [questioning] [disapproval] [agreement] [surprised] [shocked] [amazed] [startled] [wondering] [curious] [eager] [doubtful]` atau emoji langsung. Daftar bahasa dan speed ada di `GET /`.

## Env

- `BLOB_READ_WRITE_TOKEN` token Vercel Blob (penyimpanan sementara)
- `VERITY_SECRET` kunci tanda tangan URL (opsional)
- `API_KEY` opsional, jika diisi wajib header `Authorization: Bearer KEY`
