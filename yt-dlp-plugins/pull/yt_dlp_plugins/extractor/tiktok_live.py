from yt_dlp.extractor.tiktok import TikTokLiveIE
from yt_dlp.utils import ExtractorError


class PullTikTokLiveIE(TikTokLiveIE):
    """Keep the live FLV formats if TikTok's optional HLS lookup fails."""

    IE_NAME = 'pull:tiktok:live'

    def _call_api(self, url, param, room_id, uploader, key=None):
        try:
            return super()._call_api(url, param, room_id, uploader, key=key)
        except ExtractorError as error:
            # The primary room lookup has already established that it is live.
            # Only the secondary request for a guest's HLS URL is optional.
            if key != 'LiveRoomInfo' or not error.expected:
                raise
            return {}
