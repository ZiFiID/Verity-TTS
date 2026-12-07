import asyncio
import json
import sys

import nodriver as uc

BOARD_URL = "https://www.101soundboards.com/tts/1546123-verity-minecraft-tts-text-to-speech"
KEEP = {"cf_clearance", "tts_session", "guest_session"}
OUTPUT = "verity-session.json"
TIMEOUT = 180


def enum_value(value):
    return str(getattr(value, "value", value) or "")


def convert(cookie):
    return {
        "name": cookie.name,
        "value": cookie.value,
        "domain": cookie.domain,
        "path": cookie.path or "/",
        "secure": bool(cookie.secure),
        "httpOnly": bool(cookie.http_only),
        "sameSite": "no_restriction" if enum_value(cookie.same_site).lower() == "none" else "lax",
    }


async def wait_ready(page):
    loop = asyncio.get_event_loop()
    deadline = loop.time() + TIMEOUT
    while loop.time() < deadline:
        title = str(await page.evaluate("document.title") or "").lower()
        has_token = await page.evaluate("/XSRF-TOKEN=/.test(document.cookie)")
        if has_token and "just a moment" not in title and "attention required" not in title:
            return True
        await asyncio.sleep(1)
    return False


async def main():
    browser = await uc.start()
    page = await browser.get(BOARD_URL)
    if not await wait_ready(page):
        print("The Cloudflare challenge was not completed in time", file=sys.stderr)
        browser.stop()
        sys.exit(1)
    user_agent = await page.evaluate("navigator.userAgent")
    cookies = [convert(c) for c in await browser.cookies.get_all() if c.name in KEEP]
    with open(OUTPUT, "w", encoding="utf-8") as handle:
        json.dump({"VERITY_UA": user_agent, "VERITY_COOKIES": cookies}, handle, indent=2)
    names = ", ".join(c["name"] for c in cookies)
    print(f"Saved {len(cookies)} cookies ({names}) to {OUTPUT}")
    browser.stop()


if __name__ == "__main__":
    uc.loop().run_until_complete(main())
