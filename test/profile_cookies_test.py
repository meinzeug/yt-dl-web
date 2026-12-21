import io
import unittest
from http.cookiejar import Cookie

from yt_dlp.cookies import YoutubeDLCookieJar
from profile_cookies import write_cookies


def sample(domain, value, expires=None):
    return Cookie(0, 'fixture', value, None, False, domain, True, domain.startswith('.'),
                  '/', True, True, expires, expires is None, None, None, {})


class ProfileSnapshotTest(unittest.TestCase):
    def test_scoped_netscape_file(self):
        source = YoutubeDLCookieJar()
        source.set_cookie(sample('.youtube.com', 'youtube-only'))
        source.set_cookie(sample('.youtube.com.example.org', 'unrelated'))
        source.set_cookie(sample('.example.com', 'other'))
        source.set_cookie(sample('www.youtube.com', 'expired', 100))
        output = io.StringIO()
        self.assertTrue(write_cookies(source, output, 'youtube'))
        self.assertTrue(output.getvalue().startswith('# Netscape HTTP Cookie File\n# Pull YouTube\n'))
        output.seek(0)
        restored = YoutubeDLCookieJar()
        restored.load(output)
        self.assertEqual([(cookie.domain, cookie.value, cookie.secure) for cookie in restored],
                         [('.youtube.com', 'youtube-only', True)])

    def test_empty_or_invalid_profile_writes_nothing(self):
        source = YoutubeDLCookieJar()
        source.set_cookie(sample('.example.com', 'other'))
        source.set_cookie(sample('.youtube.com', 'invalid\nline'))
        output = io.StringIO()
        self.assertFalse(write_cookies(source, output, 'youtube'))
        self.assertEqual(output.getvalue(), '')

    def test_other_media_sessions_stay_separate(self):
        source = YoutubeDLCookieJar()
        sites = ['.tiktok.com', 'www.instagram.com', '.facebook.com', '.twitch.tv',
                 '.vimeo.com', '.soundcloud.com']
        for site in sites + ['.youtube.com', '.google.com', '.example.org',
                             '.instagram.com.example.org', '.notfacebook.com']:
            source.set_cookie(sample(site, 'fixture'))
        output = io.StringIO()
        self.assertTrue(write_cookies(source, output, 'other'))
        self.assertTrue(output.getvalue().startswith('# Netscape HTTP Cookie File\n# Pull Other\n'))
        output.seek(0)
        restored = YoutubeDLCookieJar()
        restored.load(output)
        self.assertCountEqual([c.domain for c in restored], sites)

    def test_youtube_is_not_an_other_platform(self):
        source = YoutubeDLCookieJar()
        source.set_cookie(sample('.youtube.com', 'fixture'))
        output = io.StringIO()
        self.assertFalse(write_cookies(source, output, 'other'))
        self.assertEqual(output.getvalue(), '')
