[Deutsch](README.md) · **English**

# Pull · Downloads and live recordings

Save videos, music and live streams from your browser. Cut clips while recording and send finished videos straight to your phone. Pull runs locally with [yt-dlp](https://github.com/yt-dlp/yt-dlp) and [FFmpeg](https://ffmpeg.org/).

![Pull dashboard with the link input, live shortcuts and current jobs](docs/images/en/dashboard.png)

[Start](#quick-start) · [Connection](#internet-access) · [Tailscale](#set-up-tailscale) · [Sign-in](#browser-profiles-and-cookies) · [Downloads](#video-and-audio) · [Live](#live-streams) · [Studio](#recording-studio) · [Clips](#live-clip) · [Library](#library-and-transfers) · [Configuration](#configuration)

The screenshots use sample data. Devices, browser profiles and available formats depend on your installation.

## Quick start

On Linux, install Node.js 22 or later, npm, Bash, curl, Python 3 with `venv`, FFmpeg and ffprobe. Protected connections also require a C compiler, recent Linux headers and a kernel with Landlock network rules and seccomp. Tailscale discovery uses `pgrep` from procps.

```bash
git clone https://github.com/meinzeug/yt-dl-web.git
cd yt-dl-web
./start.sh
```

1. If setup needs to download packages, Pull asks for the port of your local HTTP proxy before making its first request. Type `DIRECT` to explicitly allow direct internet access. If a connection is already configured, the installer uses it.
2. Open [localhost:3080](http://localhost:3080). If the port is busy, the startup script prints the selected address. On a fresh installation with no connection selected, the library remains accessible and external requests stay blocked until you choose a connection.
3. Click the gear icon to open **Einstellungen**. Choose **English** and click **Einstellungen speichern**. German is the default. Settings has four tabs for **Connection**, **Tailscale**, **Sign-in** and **Downloads**.

`./start.sh` manages yt-dlp inside `.venv`. After a successful update, it waits at least a day before checking again. Set `YTDLP_BIN` to use your own installation. If the dependencies are already installed and yt-dlp is on your path, run `npm start` or use `npm run dev` for development. Press `Ctrl+C` to stop Pull.

## Internet access

![Connection settings with status and Taildrop options](docs/images/en/connection.png)

| Selection | How Pull connects |
| --- | --- |
| **Local proxy** | A trusted HTTP proxy on `127.0.0.1` at the port you choose. Its operator controls the outgoing route. |
| **Tailscale** | A local userspace service with an active exit node verified by the setup guide. |
| **Galaxy A52** | On systems with the matching gateway, the existing service on port `17853`. Pull uses the local gateway check even when the reported online status is stale. |
| **Direct** | After confirmation, the server’s own internet connection and public IP address. |

Pull checks the local connection and periodically performs a TLS handshake with `api.ipify.org` through the proxy. The dashboard shows the connection status at the top. During an outage, Pull blocks new requests, interrupts affected transfers and automatically checks for recovery. It tries to save any live footage already received. Restart failed jobs once the connection is back. **Pull never switches to Direct automatically.**

The selected connection covers analysis, media, subtitles, redirects, stream segments and the Tailscale web API. Pull serves YouTube thumbnails locally and prevents the browser from opening third-party image URLs. Network restrictions on programs such as yt-dlp and FFmpeg also apply to their child processes. Wait for analyses, downloads and transfers to finish before changing connections.

## Set up Tailscale

Open **Settings → Tailscale**. When no API key is configured, **Connection → Add Tailscale** also takes you to the guide. Choose **Local setup without an API key** to discover local devices independently.

### Sign in for the first time

![First-time setup in Pull with sign-up links, key settings and a masked input field](docs/images/en/signin.png)

1. Check that Pull has working internet access under **Connection** and save your selection. Pull never switches to direct access automatically during an outage.
2. Choose **Create a Tailscale account** or **sign in**. The official page opens in your browser. If needed, install [Tailscale](https://tailscale.com/download) on the Pull server and your device and sign in with the same account.
3. Click **Open key settings**. Under **API access tokens**, select **Generate access token**. Choose an expiry and copy the token immediately. If this option is missing, check the [required account permissions](https://tailscale.com/docs/reference/tailscale-api).
4. Return to Pull and paste the token starting with `tskey-api-` in the masked **API key for Pull** field. Click **Connect account**. Pull checks access by requesting the device list and saves the key on the server only after verification. Clear your clipboard afterwards.

Signing in to the website does not automatically pass an API key to Pull. **You do not need an additional auth key to connect your account.** An [auth key](https://tailscale.com/docs/reference/key-secret-management) lets you register individual devices. You can also sign in to Tailscale directly on those devices.

### View devices and register new hardware

![Account devices, approval status and one-time key setup](docs/images/en/account.png)

1. Open the setup guide. A receiving device gets a copy of a video. An exit node determines which device Pull uses to access the internet. Configure the two roles independently.
2. If you have already signed in on your device, continue to local discovery.
3. Expand **Register a new device with a one-time key** and confirm your choice. Your Tailscale account needs permission to create keys. Pull requests a [single-use auth key](https://tailscale.com/docs/features/access-control/auth-keys) valid for ten minutes. The API key stays on the server.
4. Copy the one-time key. On your new mobile device, open Tailscale’s sign-in screen and choose **⋯ → Use an auth key**. For Linux, the guide offers a command that hides your input. Clear your clipboard and refresh the device list. If required, approve the new device in the Tailscale admin console.

Leaving the step clears the key from the dashboard’s memory. Unused keys remain valid until they expire or are revoked in Tailscale. A registered device keeps its own authorization after the key expires.

### Test and apply the connection

![Successful verification on the last page of the Tailscale setup guide](docs/images/en/tailscale.png)

- **Receiving device** · Enable [Taildrop](https://tailscale.com/docs/features/taildrop) in the Tailscale admin console under **General → Send Files**. Sign in to the same account on both devices and use untagged devices. Pull asks the local Tailscale service for eligible receivers.
- **Internet access** · Enable **Run as exit node** on the outgoing device and approve the [exit node](https://tailscale.com/docs/features/exit-nodes) in the admin console. On the Pull host, a dedicated [userspace service](https://tailscale.com/docs/concepts/userspace-networking) owned by the same Linux user must already use this exit node. The setup guide shows the parameters. The service needs `--tun=userspace-networking`, an absolute `--socket` path and `--outbound-http-proxy-listen=127.0.0.1:PORT` with an available, non-reserved port.

Click **Search now → Test connection → Use selection**, then **Save settings**. Approval in your account is only the first step. Pull checks the local service and tests internet access through the proxy for outgoing connections. It leaves existing VPN services, system routes and tunnel configuration unchanged.

### Remove devices and disconnect your account

![Tailscale account controls and confirmation before removing a recipient](docs/images/en/devices.png)

- **Remove → Remove from Pull** deletes the local association. Removing the active exit pauses downloads. Removing the selected recipient turns off sending. Choose **Add device** to set it up again. To [remove a device from the entire tailnet](https://tailscale.com/docs/features/access-control/device-management/how-to/remove), use the link to the Tailscale admin console.
- **Change API key** replaces the existing key after verification. Pull stores a key entered in the dashboard in `~/.config/yt-dl-web/tailscale-account.json` with file permissions `0600`. Keep backups of this file private too.
- **Disconnect account** deletes the key saved by Pull and disables automatic loading of an external key file. Existing files such as `~/tail.txt` stay intact. Use **Reconnect using file** to enable the file again. The local tunnel and registered devices remain connected. To revoke the API key itself, open [key settings](https://login.tailscale.com/admin/settings/keys).

## Browser profiles and cookies

![Independent sign-in options for YouTube and other platforms](docs/images/en/profiles.png)

For **YouTube** and **Other platforms**, choose the server default, **Signed out**, an available cookie file or a detected browser profile. Pull looks for Chrome, Chromium, Brave, Edge, Vivaldi and Firefox profiles on the server. Profiles on a remote device used to open the dashboard are unavailable to the server.

Under **Settings → Sign-in**, choose a browser profile for each source you want to use, confirm access and save. Pull uses the selected profile directly and creates a private copy in the project folder. YouTube starts signed out by default.

| Sign-in source | File | Sites included |
| --- | --- | --- |
| YouTube | `youtube-cookies.txt` | YouTube |
| Other platforms | `cookies.txt` | TikTok, Instagram, Facebook, Twitch, Vimeo and SoundCloud |

- Switching profiles updates only the corresponding copy. After signing in again in the same profile, save the **Sign-in** tab again to update `cookies.txt`. The button next to each file lets you create or refresh its copy at any time.
- If no matching cookies are found, sign in to the site in the selected browser profile. Failed exports preserve the previous files and settings. The export uses the `yt-dlp` Python package installed locally by `start.sh`.
- Select **Cookie file** to use a saved copy. **Signed out** or **Server default** removes the corresponding copy created by Pull. Switching profiles leaves custom files and paths configured through `PULL_YOUTUBE_COOKIES` or `YTDLP_COOKIES` untouched.

Cookie files contain private session data. Keep them secret and never commit them to Git. Pull creates Netscape-format copies with file permissions `0600`. The dashboard only shows file status.

## Video and audio

![Download setup with quality, trimming and extra options](docs/images/en/download.png)

Paste a single link and click **Analyze**. Choose video quality up to 4K or extract MP3, M4A, Opus or WAV. Under **Clip & options**, select a time range, cut to the frame, embed chapters, cover art or subtitles, or use SponsorBlock on YouTube. Click **Start download** to queue the job.

Availability depends on the platform and installed yt-dlp version. Pull handles single items from YouTube, TikTok, Vimeo, SoundCloud and other supported sites. Two transfers can run at once. Starting a live recording requires a free slot.

## Live streams

![Live analysis with quality, time limit and recording controls](docs/images/en/live.png)

1. Select **Live stream** and paste a YouTube link, channel handle or TikTok profile. Check a saved channel with one click in **Live shortcuts**.
2. **Analyze** only checks the source. When a stream is running, Pull shows **LIVE**. Choose the quality and **No limit**, a preset duration or **Custom**. After 30 minutes, analyze again.
3. **Start recording** opens the studio. Keep the server running. You can close the browser tab. Pull saves the recording when the timer expires or the stream ends.

## Recording studio

![Studio preview, timeline, markers and clip export](docs/images/en/studio.png)

The preview starts muted a few seconds behind live. Pausing or rewinding only affects playback. Press **M** to add a marker, then **I** and **O** to set the clip boundaries. Check the range with **Play selection** and click **Export clip**. Recording continues during export.

**Stop & save** finalizes an MP4 with video and audio. Allow temporary space for both the raw footage and the MP4. **Cancel** discards the recording after confirmation. Exported clips are kept. Press **Esc** to leave the studio and reopen it from the job list.

## Live clip

![Selecting a time range from the available YouTube replay](docs/images/en/clip.png)

While a YouTube stream is live, you can save an earlier section of its available replay without having started a recording. Drag the handles or enter start and end times measured from the beginning of the broadcast in seconds, `MM:SS` or `HH:MM:SS`. Presets for the last 30 seconds, one minute and five minutes follow the live edge until you edit the selection.

The broadcaster determines the replay window. In the studio you can always use footage from the beginning of your own local recording, including TikTok streams.

## Library and transfers

![Library with finished videos, search and device transfer controls](docs/images/en/library.png)

Search by title, channel or file type. For a finished video, click **Send** or **Send to Galaxy** to send a copy to the chosen device via Taildrop. The original stays in Pull. Resending and deleting require separate confirmation.

Pull stores the library entry in `.pull.json` next to the file and reloads it at startup. Older folders containing a single completed media file are also recognized. Back up the entire download directory when moving to another machine.

## Configuration

| Setting | Purpose |
| --- | --- |
| `PORT` · `NO_BROWSER=1` | Local port, default `3080`. Optionally prevent the startup script from opening a browser. |
| `PULL_DOWNLOAD_ROOT` · `YTDLP_BIN` | Media directory, default `downloads/`, and optional path to yt-dlp. |
| `DOWNLOAD_PROXY` | Default proxy in the form `http://127.0.0.1:PORT`. Pull also supports `PULL_MEDIA_PROXY` and `~/.config/yt-dl-web/media-proxy`. |
| `PULL_TAILSCALE_API_KEY_FILE` | Private API key file. Defaults to `~/tail.txt`. |
| `PULL_TAILSCALE_SOCKET` | Absolute local Taildrop socket path. Otherwise Pull checks the system service and your userspace services. An existing A52 gateway takes precedence. |
| `PULL_YOUTUBE_COOKIES` | Dedicated cookie file for YouTube. Alternatively, select a local `youtube-cookies.txt` file in Settings. |
| `YTDLP_COOKIES` · `YTDLP_COOKIES_FROM_BROWSER` | Cookie file or browser profile for other services, such as `firefox` or `chrome:Default`. |

Saved server settings in `~/.config/yt-dl-web/routing.json` take precedence over startup defaults. Pull respects `XDG_CONFIG_HOME`. Language, favorites and download presets are stored in the browser. Run the dashboard on a trusted local machine only. It has no separate user authentication.

### Troubleshooting and tests

- **Connection unconfirmed** · Check that the current Pull server is running. After all jobs finish, restart it and reload the dashboard. For a VPN outage, check the local proxy and exit node.
- **Network protection unavailable** · Protected mode requires Linux on x86-64 or ARM64, Landlock ABI 4 or later, seccomp notifications and `pidfd_getfd`. External programs stay blocked if these features are unavailable. In containers, `127.0.0.1` refers to the current network namespace. Run Pull directly on the host and keep the proxy off the LAN.
- **YouTube paused** · Pull allows one analysis and one transfer at a time, at least ten seconds between starts and a combined limit of 20 starts per hour. Analysis and download count separately. A 429 or bot check pauses requests for six hours. A 403 or access denial triggers a 30-minute pause. Check `GET /api/youtube-status`. The `.pull-youtube.json` file preserves cooldowns across restarts. Local editing remains available.
- **Tests** · Run `npm run check`, `npm test` and, with the Python environment configured, `.venv/bin/python -m unittest discover -s test -p '*_test.py'`.

Only save content you have permission to download. Follow the terms of each platform.
