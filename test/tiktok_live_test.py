"""Offline smoke tests for the yt-dlp live extractor extension."""

import sys
import unittest
from pathlib import Path
from unittest.mock import patch

from yt_dlp.extractor.tiktok import TikTokLiveIE
from yt_dlp.utils import UserNotLive

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'yt-dlp-plugins' / 'pull'))
from yt_dlp_plugins.extractor.tiktok_live import PullTikTokLiveIE


class TikTokLiveTest(unittest.TestCase):
    def test_only_optional_hls_lookup_can_be_missing(self):
        extractor = PullTikTokLiveIE()
        with patch.object(TikTokLiveIE, '_call_api', side_effect=UserNotLive()):
            with self.assertRaises(UserNotLive):
                extractor._call_api('room', 'room_id', '123', 'demo', key='data')
            self.assertEqual(extractor._call_api('detail', 'roomID', '123', 'demo', key='LiveRoomInfo'), {})

    def test_preserves_successful_live_lookup(self):
        room = {'status': 2, 'liveUrl': 'https://example.org/live.m3u8'}
        with patch.object(TikTokLiveIE, '_call_api', return_value=room):
            self.assertEqual(PullTikTokLiveIE()._call_api('detail', 'roomID', '123', 'demo', key='LiveRoomInfo'), room)


if __name__ == '__main__':
    unittest.main()
