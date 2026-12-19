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

Wähle **Livestream** und gib einen YouTube-Link, einen Kanal wie `@BerlinBerlinTV` oder ein TikTok-Profil ein. Bei einem Namen bestimmt die Plattformauswahl, wo Pull sucht. Direktlinks funktionieren auch unter **Video & Audio**.

1. **Analysieren** prüft ausschließlich den Link und zeigt bei einem laufenden Stream **LIVE** an.
2. Wähle die Videoqualität und **Ohne Limit**, eine vorgegebene Dauer oder **Eigene**. Mit **Aufnahme starten** öffnest du das Studio. Ohne Limit läuft die Aufnahme bis zum manuellen Stopp oder dem Ende der Sendung.
3. **Stoppen & speichern** schließt die Aufnahme als MP4 mit Bild und Ton ab. Ein Zeitlimit löst das Speichern automatisch aus. **Abbrechen** verwirft nach Bestätigung die laufende Aufnahme. Bereits fertige Clips bleiben erhalten.

Über das Plus im **Live-Schnellstart** kannst du Kanäle als Favoriten merken. Ein Klick auf einen Favoriten prüft den aktuellen Stream. Das Zahnrad öffnet die Voreinstellungen für Qualität, Audioformat und Dauer. Favoriten und Voreinstellungen gelten für den jeweiligen Browser und die lokale Adresse.

### Live-Clip

**Live-Clip** speichert einen bereits gesendeten Abschnitt direkt aus der YouTube-Rückschau. Die Zeiten zählen ab Sendebeginn. Du kannst einen Bereich auf der Zeitleiste wählen oder beide Zeiten eingeben. Die Vorgaben für die letzten 30 Sekunden, die letzte Minute, die letzten fünf Minuten und das gesamte verfügbare Zeitfenster folgen dem Livebild, bis du die Auswahl bearbeitest. Die Rückschau kann sich verschieben und steht nur bei manchen Streams zur Verfügung. Dafür muss keine eigene Aufnahme laufen.

Im Studio kannst du ab dem Beginn deiner eigenen Aufnahme Clips erstellen. Das funktioniert auch bei TikTok und wenn YouTube keine Rückschau anbietet.

### Aufnahmestudio

Nach **Aufnahme starten** öffnet sich das Studio automatisch. Das erste Bild erscheint, sobald FFmpeg den ersten Abschnitt geschrieben hat. Die Vorschau läuft mit einigen Sekunden Verzögerung und startet stumm. Lautstärke, Pause und Zurückspulen ändern nur die Vorschau. **Zum Livebild** bringt dich zur aktuellen Wiedergabe zurück.

1. Ziehe die Griffe auf der Zeitleiste oder spule zur gewünschten Stelle. Mit **M** merkst du dir eine Position, mit **I** und **O** setzt du Anfang und Ende eines Clips. Du kannst die Zeiten auch direkt eingeben.
2. Prüfe den Bereich mit **Auswahl abspielen** und wähle **Clip exportieren**. Unter **Meine Clips** kannst du die fertigen MP4-Dateien speichern. Die Aufnahme läuft dabei weiter.
3. Mit **Zur Übersicht** oder **Esc** verlässt du das Studio. In der Downloadliste kommst du über **Studio** zurück. Marken und Schnittzeiten bleiben beim Neuladen im selben Tab erhalten.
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

Das Skript installiert bei Bedarf die Node-Pakete, sucht einen freien Port und öffnet das Dashboard. Beendet wird es mit `Strg+C`. Für YouTube verwendet Pull in der Voreinstellung keine Cookies aus Browserprofilen oder Dateien. Für andere Plattformen kann das Startskript weiterhin vorhandene Sitzungen auswählen.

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

## Schutz vor zu vielen YouTube-Anfragen

Pull lässt pro Server höchstens eine YouTube-Analyse und einen YouTube-Transfer gleichzeitig zu. Ein Transfer kann ein Download, eine Live-Aufnahme oder ein Abruf aus der Online-Rückschau sein. Bereits lokal aufgezeichnetes Material lässt sich auch während einer Pause schneiden und speichern.

| Auslöser | Verhalten |
| --- | --- |
| Neuer Start einer Analyse oder eines Transfers | Mindestens 10 Sekunden Abstand zum vorherigen YouTube-Start |
| 20 Starts innerhalb der letzten 60 Minuten | Pause, bis der älteste Start aus dem Zeitfenster fällt |
| HTTP 429, ausdrückliche Drosselung oder Bot-Prüfung | 6 Stunden Pause |
| HTTP 403 oder „Dieser Inhalt ist nicht verfügbar“ | 30 Minuten vorsorgliche Pause, da auch ein einzelner Inhalt betroffen sein kann |

Eine Analyse und der anschließende Download zählen zusammen als zwei Starts. Ein Start kann mehrere HTTP-Anfragen erzeugen. Innerhalb von yt-dlp liegen zusätzlich zwei Sekunden zwischen den Anfragen zur Ermittlung der Videodaten. Pull schaltet die Wiederholungen für Extraktion, Übertragung und einzelne Fragmente bei YouTube aus. Es wechselt bei Fehlern weder das Browserprofil noch die Anmeldemethode. Für ein eingebettetes YouTube-Video bitte den direkten YouTube-Link verwenden.

Die Zeiten sind lokale Vorsichtsmaßnahmen. Sie garantieren keine Freigabe durch YouTube. Die Oberfläche zeigt Grund und Ende der Pause an. Betroffene wartende Aufträge werden beim Startversuch mit einem Hinweis beendet. Nach der Pause kannst du sie bewusst neu anstoßen. Andere Anbieter und die Mediathek bleiben verfügbar.

Pull speichert den gemeinsamen Stundenzähler und das Ende der Pause in `.pull-youtube.json` im Download-Verzeichnis. Die Datei enthält ausschließlich Startzeiten, Ablaufzeit und eine Fehlerkategorie. Ein Neustart oder ein weiterer Server mit derselben Mediathek übernimmt diese Werte. Den aktuellen Status liefert `GET /api/youtube-status`. Abgewiesene YouTube-Anfragen erhalten HTTP 429 und einen `Retry-After`-Header in Sekunden.

## Konfiguration

| Variable | Standard | Bedeutung |
| --- | --- | --- |
| `PORT` | `3080` | HTTP-Port des lokalen Dashboards auf `127.0.0.1` |
| `PULL_DOWNLOAD_ROOT` | `downloads/` im Projekt | Verzeichnis für Medien und Mediathek-Einträge |
| `YTDLP_BIN` | `yt-dlp` | Pfad oder Name der yt-dlp-Datei |
| `PULL_YOUTUBE_COOKIES` | – | Optionaler Pfad zu einer ausschließlich für YouTube gewählten Cookie-Datei im Netscape-Format |
| `YTDLP_COOKIES` | – | Pfad zu einer Netscape-Cookie-Datei für andere Plattformen |
| `YTDLP_COOKIES_FROM_BROWSER` | – | Browserprofil für andere Plattformen, z. B. `firefox` oder `chrome:Default` |

## Mediathek

Pull speichert fertige Dateien dauerhaft. Die **Mediathek** lässt sich nach Titel, Kanal oder Dateityp durchsuchen. Beim Neustart liest Pull für jeden Auftrag die lokale Datei `.pull.json` neben der Mediendatei. Ältere Auftragsordner mit einer eindeutigen fertigen Mediendatei werden auch ohne diese Metadaten eingelesen. In dem Fall dienen Dateiname und Änderungsdatum als Ersatz. Über den Papierkorb entfernst du nach Bestätigung die Datei und ihren Listeneintrag.

Wenn Pull nach einem Update eine veraltete Serverversion meldet, schließe laufende Downloads ab und starte den Server neu. Bei einem regulären Herunterfahren versucht Pull, laufende Aufnahmen abzuschließen. Bei einem Stromausfall oder erzwungenen Prozessabbruch können unfertige Aufnahmen verloren gehen.

## Hinweise

- Das Dashboard verarbeitet bewusst immer nur ein einzelnes Video, keine Playlists.
- Welche Qualitätsstufen, Untertitel und Metadaten verfügbar sind, hängt von der jeweiligen Plattform und dem konkreten Inhalt ab.
- Zwei Downloads oder Aufnahmen können gleichzeitig laufen. Für YouTube gilt zusätzlich das Limit von einem Transfer. Normale Downloads warten bei Bedarf. Eine neue Live-Aufnahme braucht sofort einen freien Platz. Zusätzlich kann jeweils ein lokaler Live-Ausschnitt exportiert werden.
- Lokale und private Netzwerkadressen werden als Downloadquelle abgelehnt.
- Eine optionale Cookie-Datei für YouTube enthält vertrauliche Anmeldedaten. Speichere sie außerhalb des Projekts und schütze sie vor dem Zugriff anderer Benutzer.
- Lade nur Inhalte herunter, für die du die notwendigen Rechte besitzt, und beachte die Nutzungsbedingungen der jeweiligen Plattform.
