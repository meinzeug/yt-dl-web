# PULL — yt-dl-web

Ein lokales, responsives Web-Dashboard für [yt-dlp](https://github.com/yt-dlp/yt-dlp). Links analysieren, Videoqualität oder Audioformat wählen und den Download-Fortschritt direkt im Browser verfolgen.

Neben YouTube funktionieren alle Plattformen, die von der installierten yt-dlp-Version unterstützt werden, unter anderem Vimeo, TikTok, Instagram, Facebook, X, Twitch, SoundCloud und viele Mediatheken.

## Funktionen

- Ganze Videos oder frei wählbare Ausschnitte über Start- und Endzeit
- Optional framegenaue Schnitte mit FFmpeg
- Video bis 4K sowie MP3, M4A, Opus und WAV
- Metadaten, Kapitel und Cover in die fertige Datei einbetten
- Vorhandene oder automatisch erzeugte Untertitel einbetten
- SponsorBlock-Segmente bei YouTube optional entfernen
- Vorschau, Fortschritt, Warteschlange und Abbruch direkt im Browser

## Voraussetzungen

- Node.js 20 oder neuer
- `yt-dlp` im `PATH`
- `ffmpeg` zum Zusammenführen und Konvertieren von Video/Audio

Unter Debian/Ubuntu lässt sich `ffmpeg` über die Paketverwaltung installieren. Für `yt-dlp` empfiehlt sich die jeweils aktuelle offizielle Version.

## Start

Am einfachsten startest du alles mit:

```bash
./start.sh
```

Das Skript installiert bei Bedarf die Node-Pakete, aktiviert automatisch Cookies aus einem vorhandenen Browser, sucht einen freien Port und öffnet das Dashboard. Wenn ein Browser mehrere Profile besitzt und YouTube eine Sitzung ablehnt, findet das Backend automatisch ein funktionierendes Profil und verwendet es auch für den anschließenden Download. Beendet wird es mit `Strg+C`.

Die für aktuelle YouTube-JavaScript-Challenges benötigte Node-Laufzeit und offizielle `yt-dlp-ejs`-Komponente werden automatisch verwendet.

Alternativ ist der manuelle Start weiterhin möglich:

```bash
npm install
npm start
```

Danach ist das Dashboard unter [http://localhost:3080](http://localhost:3080) erreichbar.

Für die Entwicklung mit automatischem Neustart:

```bash
npm run dev
```

## Konfiguration

| Variable | Standard | Bedeutung |
| --- | --- | --- |
| `PORT` | `3080` | HTTP-Port des Dashboards |
| `YTDLP_BIN` | `yt-dlp` | Pfad oder Name der yt-dlp-Datei |
| `YTDLP_COOKIES` | – | Pfad zu einer Netscape-Cookie-Datei für Plattform-Logins |
| `YTDLP_COOKIES_FROM_BROWSER` | – | Browserprofil für yt-dlp, z. B. `firefox` oder `chrome:Default` |

Die fertigen Dateien werden in `downloads/` abgelegt und nach 24 Stunden aus der laufenden Sitzung entfernt. Über das X im Dashboard kann ein Download abgebrochen und samt Datei sofort gelöscht werden.

## Hinweise

- Das Dashboard verarbeitet bewusst immer nur ein einzelnes Video, keine Playlists.
- Welche Qualitätsstufen, Untertitel und Metadaten verfügbar sind, hängt von der jeweiligen Plattform und dem konkreten Inhalt ab.
- Maximal zwei Downloads laufen gleichzeitig; weitere warten in der Warteschlange.
- Lokale und private Netzwerkadressen werden als Downloadquelle abgelehnt.
- Falls YouTube eine Anmeldung verlangt, kann ein vorhandenes Browserprofil beispielsweise mit `YTDLP_COOKIES_FROM_BROWSER=firefox npm start` genutzt werden.
- Lade nur Inhalte herunter, für die du die notwendigen Rechte besitzt, und beachte die Nutzungsbedingungen der jeweiligen Plattform.
