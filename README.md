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
- Livestreams von YouTube und TikTok als MP4 aufnehmen und während der Sendung Ausschnitte speichern

## Livestreams und Ausschnitte

Füge einen Stream-Link, einen YouTube-Kanal wie `https://www.youtube.com/@BerlinBerlinTV` oder ein TikTok-Profil wie `https://www.tiktok.com/@name` ein. Klicke auf **Analysieren**. Bei einem laufenden Stream erscheint die Markierung **LIVE**.

- **Ab jetzt aufnehmen** startet eine Aufnahme in der gewählten Videoqualität. Lass die Dauer leer oder gib zum Beispiel `15:00` für 15 Minuten ein. **Stoppen & speichern** schließt die MP4-Datei ab. **Verwerfen** löscht die Aufnahme nach Bestätigung.
- **Live-Ausschnitt** speichert einen bereits gesendeten Abschnitt direkt aus der YouTube-Rückschau. Wähle zum Beispiel `00:00` bis `00:30` für die ersten 30 Sekunden, oder nutze **Letzte 30 Sek.** und **Letzte Minute**. Die Zeiten zählen ab Sendebeginn. Eine eigene Aufnahme muss dafür nicht laufen. Wie weit du zurückgehen kannst, hängt vom angezeigten Zeitfenster des Streams ab.
- **Ausschnitt** im Aufnahmestudio erstellt eine zweite MP4-Datei aus deiner eigenen Aufnahme. Hier zählen die Zeiten ab dem lokalen Aufnahmebeginn. Das funktioniert auch bei TikTok und wenn YouTube keine Rückschau anbietet.

### Aufnahmestudio

Nach **Aufnahme starten** öffnet sich das Studio automatisch. Das erste Bild erscheint, sobald FFmpeg den ersten Abschnitt geschrieben hat. Die Vorschau läuft mit einigen Sekunden Verzögerung und startet stumm. Lautstärke, Pause und Zurückspulen ändern nur die Vorschau. **Zum Livebild** bringt dich zur aktuellen Wiedergabe zurück.

1. Spule auf der Zeitleiste an die gewünschte Stelle. Mit **M** merkst du dir eine Position, mit **I** und **O** setzt du Anfang und Ende eines Clips. Du kannst die Zeiten auch direkt eingeben.
2. Prüfe den Bereich mit **Auswahl abspielen** und wähle **Clip exportieren**. Unter **Meine Clips** kannst du die fertigen MP4-Dateien speichern. Die Aufnahme läuft dabei weiter.
3. Mit **Zur Übersicht** oder **Esc** verlässt du das Studio. In der Warteschlange bringt dich **Studio öffnen** zurück. Marken und Schnittzeiten bleiben beim Neuladen im selben Tab erhalten.
4. **Stoppen & speichern** schließt die Aufnahme ab. Im Studio kannst du die fertige Datei ansehen, speichern und weitere Clips daraus erstellen.

Zeiten kannst du in Sekunden, `MM:SS` oder `HH:MM:SS` eingeben. Lass den Server während der Aufnahme laufen. Du kannst den Tab schließen und die Warteschlange später wieder öffnen. Beim Speichern wird vorübergehend Platz für die Aufnahme und die fertige MP4-Datei benötigt. Ist die Analyse älter als 30 Minuten, analysiere den Link vor einer neuen Aufnahme oder Rückschau erneut.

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
- Zwei Downloads oder Aufnahmen können gleichzeitig laufen. Normale Downloads warten bei Bedarf. Eine neue Live-Aufnahme braucht sofort einen freien Platz. Zusätzlich kann jeweils ein Live-Ausschnitt exportiert werden.
- Lokale und private Netzwerkadressen werden als Downloadquelle abgelehnt.
- Falls YouTube eine Anmeldung verlangt, kann ein vorhandenes Browserprofil beispielsweise mit `YTDLP_COOKIES_FROM_BROWSER=firefox npm start` genutzt werden.
- Lade nur Inhalte herunter, für die du die notwendigen Rechte besitzt, und beachte die Nutzungsbedingungen der jeweiligen Plattform.
