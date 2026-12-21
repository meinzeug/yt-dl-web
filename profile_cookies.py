"""Private, site-limited Netscape copies for confirmed Pull sign-in sources."""
import io
import json
import os
import sys

from yt_dlp import YoutubeDL
from yt_dlp.cookies import YoutubeDLCookieJar

# Never export an entire profile or take arbitrary domains from the client.
SITES = {
    'youtube': ('youtube.com',),
    'other': ('tiktok.com', 'instagram.com', 'facebook.com', 'twitch.tv', 'vimeo.com', 'soundcloud.com'),
}


def write_cookies(source, output, group):
    # Apply yt-dlp's cookie policy for each media site without fetching a URL.
    selected = YoutubeDLCookieJar()
    for site in SITES[group]:
        for cookie in source.get_cookies_for_url(f'https://www.{site}/'):
            if cookie.domain.lstrip('.').lower() not in (site, 'www.' + site):
                continue
            if not cookie.value or any(c in field for field in (cookie.name, cookie.value, cookie.path)
                                       for c in '\t\r\n'):
                continue
            selected.set_cookie(cookie)
    if not selected:
        return False

    buffer = io.StringIO()
    selected.save(buffer)
    marker = 'YouTube' if group == 'youtube' else 'Other'
    output.write(f'# Netscape HTTP Cookie File\n# Pull {marker}\n')
    output.write(buffer.getvalue().split('\n', 1)[1])
    return True


def main():
    os.umask(0o077)
    browser, profile, group = json.load(sys.stdin)
    options = {'cookiesfrombrowser': (browser, profile), 'quiet': True,
               'no_warnings': True, 'cachedir': False}
    # Pull supplies a new, owner-only file descriptor. Do not send cookie
    # contents or yt-dlp diagnostics to the browser or to the service journal.
    with os.fdopen(3, 'w', encoding='utf-8', newline='\n') as output:
        with YoutubeDL(options, auto_init=False) as downloader:
            if not write_cookies(downloader.cookiejar, output, group):
                return 3
    return 0


if __name__ == '__main__':
    sys.exit(main())
