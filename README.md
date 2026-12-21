**Deutsch** · [English](README.en.md)

# Pull · Downloads und Live-Aufnahmen

Videos, Musik und Livestreams im Browser speichern, während der Aufnahme Clips schneiden und fertige Videos direkt ans eigene Handy senden. Pull läuft lokal mit [yt-dlp](https://github.com/yt-dlp/yt-dlp) und [FFmpeg](https://ffmpeg.org/).

![Pull-Dashboard mit Eingabefeld, Live-Schnellstart und aktuellen Aufträgen](docs/images/de/dashboard.png)

[Start](#schnellstart) · [Verbindung](#internetzugang) · [Tailscale](#tailscale-einrichten) · [Anmeldung](#browserprofile-und-cookies) · [Downloads](#video-und-audio) · [Live](#livestreams) · [Studio](#aufnahmestudio) · [Clips](#live-clip) · [Mediathek](#mediathek-und-versand) · [Konfiguration](#konfiguration)

Die Screenshots zeigen das Dashboard mit Beispieldaten. Geräte, Browserprofile und verfügbare Formate hängen von deiner Installation ab.

## Schnellstart

Für Linux benötigst du Node.js ab Version 22, npm, Bash, curl, Python 3 mit `venv`, FFmpeg und ffprobe. Für geschützte Verbindungen kommen ein C-Compiler, aktuelle Linux-Header und ein Kernel mit Landlock-Netzwerkregeln und seccomp hinzu. Für die automatische Tailscale-Suche braucht Pull `pgrep` aus procps.

```bash
git clone https://github.com/meinzeug/yt-dl-web.git
cd yt-dl-web
./start.sh
```

1. Falls für die Installation Pakete fehlen, fragt Pull vor dem ersten Abruf nach dem Port deines lokalen HTTP-Proxys. Mit `DIRECT` erlaubst du ausdrücklich den direkten Internetzugang. Einen bereits konfigurierten Zugang verwendet Pull auch für die Installation.
2. Öffne [localhost:3080](http://localhost:3080). Ist der Port belegt, zeigt das Startskript die verwendete Adresse im Terminal an. Bei einer frischen Installation ohne gewählten Zugang bleibt die Mediathek verfügbar, externe Abrufe warten auf deine Auswahl.
3. Über das Zahnrad erreichst du **Verbindung**, **Tailscale**, **Anmeldung** und **Downloads**. Deutsch ist voreingestellt. Für Englisch wähle **English** und speichere die Einstellungen.

`./start.sh` verwaltet yt-dlp in `.venv` und prüft nach einer erfolgreichen Aktualisierung frühestens am nächsten Tag erneut. Mit `YTDLP_BIN` kannst du eine eigene Installation verwenden. Sind die Abhängigkeiten bereits installiert und ist yt-dlp im Suchpfad, genügen `npm start` oder für die Entwicklung `npm run dev`. Beende Pull mit `Strg+C`.

## Internetzugang

![Einstellungen für Internetzugang, Verbindungsstatus und Taildrop](docs/images/de/connection.png)

| Auswahl | Was Pull verwendet |
| --- | --- |
| **Lokaler Proxy** | Einen vertrauenswürdigen HTTP-Proxy auf `127.0.0.1` und dem gewählten Port. Der Betreiber des Proxys bestimmt dessen Ausgang. |
| **Tailscale** | Einen im Assistenten geprüften lokalen Userspace-Dienst mit aktiver Exit Node. |
| **Galaxy A52** | Auf Installationen mit dem passenden Gateway den vorhandenen Zugang auf Port `17853`. Die lokale Gateway-Prüfung zählt auch bei veraltetem Online-Status. |
| **Normal** | Nach deiner Bestätigung den direkten Zugang mit der öffentlichen IP des Servers. |

Pull prüft den lokalen Zugang und führt über den Proxy regelmäßig einen TLS-Verbindungsaufbau zu `api.ipify.org` durch. Der Status erscheint oben im Dashboard. Beim Ausfall blockiert Pull neue Abrufe, unterbricht betroffene Transfers und prüft die Verbindung automatisch erneut. Bereits empfangene Live-Daten versucht Pull zu sichern. Fehlgeschlagene Aufträge kannst du nach der Wiederherstellung neu starten. **Pull wechselt nie automatisch auf Normal.**

Die gewählte Verbindung gilt für Analyse, Medien, Untertitel, Weiterleitungen, Streamsegmente und die Tailscale-Web-API. YouTube-Vorschaubilder kommen über Pull. Fremde Bildadressen öffnet der Browser nicht. Der Verbindungsschutz für Programme wie yt-dlp und FFmpeg gilt auch für deren Unterprozesse. Warte vor dem Wechsel, bis Analysen, Downloads und Übertragungen abgeschlossen sind.

## Tailscale einrichten

Öffne **Einstellungen → Tailscale**. Wenn noch kein API-Key hinterlegt ist, führt auch **Verbindung → Tailscale hinzufügen** zur Anleitung. Für die lokale Gerätesuche kannst du **Lokale Einrichtung ohne API-Key** wählen.

### Zum ersten Mal anmelden

![Anleitung in Pull mit Registrierung, Link zur Schlüsselverwaltung und verdecktem Eingabefeld](docs/images/de/signin.png)

1. Stelle unter **Verbindung** sicher, dass Pull einen funktionierenden Internetzugang hat. Speichere deine Auswahl. Pull wechselt bei einem Ausfall nie selbstständig zum Direktzugang.
2. Wähle **Tailscale-Konto erstellen** oder **anmelden**. Die offizielle Seite öffnet sich in deinem Browser. Richte bei Bedarf [Tailscale](https://tailscale.com/download) auf dem Pull-Rechner und deinem Gerät mit demselben Konto ein.
3. Klicke **Zur Schlüsselverwaltung**. Wähle dort unter **API access tokens** den Punkt **Generate access token**. Wähle die Gültigkeitsdauer und kopiere den neuen Token sofort. Falls die Option fehlt, prüfe die [erforderlichen Kontorechte](https://tailscale.com/docs/reference/tailscale-api).
4. Zurück in Pull fügst du den Token mit dem Anfang `tskey-api-` ins verdeckte Feld **API-Key für Pull** ein und klickst **Konto verbinden**. Pull prüft den Zugang anhand der Geräteliste. Erst bei Erfolg speichert es den Schlüssel auf dem Server. Leere danach die Zwischenablage.

Die Anmeldung im Browser übergibt den API-Key nicht automatisch. **Du brauchst keinen zusätzlichen Auth Key für das Konto.** Ein [Auth Key](https://tailscale.com/docs/reference/key-secret-management) dient der Anmeldung einzelner Geräte. Du kannst dich dort auch direkt bei Tailscale anmelden.

### Geräte im Konto anzeigen und anmelden

![Geräteliste mit Freigabestatus und Anmeldung über einen Einmalschlüssel](docs/images/de/account.png)

1. Öffne den Einrichtungsassistenten. Ein Empfangsgerät erhält eine Videokopie. Eine Exit Node bestimmt, über welches Gerät Pull ins Internet geht. Beide Rollen lassen sich unabhängig einrichten.
2. Für ein bereits angemeldetes Gerät geht es direkt mit der lokalen Suche weiter.
3. Für neue Hardware öffne **Neues Gerät mit Einmalschlüssel anmelden** und bestätige die Erstellung. Dafür muss dein Tailscale-Konto Schlüssel erstellen dürfen. Pull fordert einen [einmal verwendbaren Anmeldeschlüssel](https://tailscale.com/docs/features/access-control/auth-keys) mit zehn Minuten Gültigkeit an. Der API-Schlüssel bleibt auf dem Server.
4. Kopiere den Einmalschlüssel. Öffne auf dem neuen Mobilgerät die Tailscale-Anmeldung und wähle **⋯ → Use an auth key**. Für Linux zeigt der Assistent eine verdeckte Eingabe. Leere danach die Zwischenablage und aktualisiere die Geräteliste. Falls nötig, gib das Gerät in der Tailscale-Verwaltung frei.

Beim Verlassen des Schritts entfernt Pull den Schlüssel aus dem Speicher der Oberfläche. Unbenutzte Schlüssel bleiben bis zum Ablauf oder Widerruf in Tailscale gültig. Ein angemeldetes Gerät bleibt anschließend verbunden, solange seine eigene Autorisierung gilt.

### Verbindung prüfen und übernehmen

![Bestätigung im letzten Schritt des Tailscale-Assistenten](docs/images/de/tailscale.png)

- **Empfangsgerät** · Aktiviere [Taildrop](https://tailscale.com/docs/features/taildrop) in der Tailscale-Verwaltung unter **General → Send Files**. Melde beide Geräte mit demselben Konto an und verwende Geräte ohne Tags. Pull fragt den lokalen Tailscale-Dienst nach zulässigen Empfängern.
- **Internetzugang** · Aktiviere auf dem Ausgangsgerät **Run as exit node** und gib die [Exit Node](https://tailscale.com/docs/features/exit-nodes) in der Verwaltung frei. Auf dem Pull-Rechner muss ein eigener [Userspace-Dienst](https://tailscale.com/docs/concepts/userspace-networking) desselben Linux-Benutzers diese Exit Node bereits verwenden. Der Assistent zeigt die benötigten Parameter. Der Dienst braucht `--tun=userspace-networking`, einen absoluten `--socket`-Pfad und `--outbound-http-proxy-listen=127.0.0.1:PORT` mit einem freien, nicht reservierten Port.

Klicke **Jetzt suchen → Verbindung prüfen → Übernehmen** und anschließend **Einstellungen speichern**. Eine Freigabe im Konto allein genügt für den Datenverkehr noch nicht. Pull prüft den lokalen Dienst und bei Internetzugängen auch den Weg durch den Proxy. Es installiert keinen VPN-Dienst und verändert weder Systemrouten noch die Konfiguration bestehender Tunnel.

### Geräte entfernen und Konto trennen

![Tailscale-Kontoverwaltung und Bestätigung für das Entfernen eines Empfängers](docs/images/de/devices.png)

- **Entfernen → Aus Pull entfernen** löscht die lokale Zuordnung. Beim aktiven Ausgang pausiert Pull die Downloads. Beim ausgewählten Empfänger schaltet es den Versand aus. Über **Gerät hinzufügen** kannst du das Gerät wieder einrichten. Für eine [Entfernung aus dem gesamten Tailnet](https://tailscale.com/docs/features/access-control/device-management/how-to/remove) öffne die verlinkte Tailscale-Geräteverwaltung.
- **API-Key ändern** ersetzt den Schlüssel nach erfolgreicher Prüfung. Pull speichert einen über das Dashboard eingegebenen Key unter `~/.config/yt-dl-web/tailscale-account.json` mit Dateirechten `0600`. Halte auch Backups dieser Datei privat.
- **Konto trennen** löscht den von Pull gespeicherten Key und unterbindet das automatische Einlesen einer externen Schlüsseldatei. Eine bereits vorhandene Datei wie `~/tail.txt` bleibt erhalten. Du kannst sie mit **Über Datei erneut verbinden** wieder verwenden. Der lokale Tunnel und angemeldete Geräte bleiben aktiv. Um den API-Key selbst zu widerrufen, öffne die [Schlüsselverwaltung](https://login.tailscale.com/admin/settings/keys).

## Browserprofile und Cookies

![Getrennte Anmeldeoptionen für YouTube und andere Plattformen](docs/images/de/profiles.png)

Wähle für **YouTube** und **Andere Plattformen** separat die Servervorgabe, **Ohne Anmeldung**, eine vorhandene Cookie-Datei oder ein erkanntes Browserprofil. Pull sucht auf dem Server nach Chrome, Chromium, Brave, Edge, Vivaldi und Firefox. Ein Profil auf dem entfernten Gerät, mit dem du das Dashboard öffnest, steht dem Server nicht automatisch zur Verfügung.

Wähle unter **Einstellungen → Anmeldung** für jede Anmeldequelle ein Profil. Bestätige den Zugriff und speichere die Einstellungen. Pull verwendet das ausgewählte Profil direkt und erstellt eine private Kopie im Projektordner. YouTube startet standardmäßig ohne Anmeldung.

| Anmeldequelle | Datei | Enthaltene Websites |
| --- | --- | --- |
| YouTube | `youtube-cookies.txt` | YouTube |
| Andere Plattformen | `cookies.txt` | TikTok, Instagram, Facebook, Twitch, Vimeo und SoundCloud |

- Beim Profilwechsel ersetzt Pull nur die zugehörige Kopie. Nach einer neuen Anmeldung im selben Profil kannst du unter **Anmeldung** erneut speichern, um `cookies.txt` zu aktualisieren. Über die Schaltfläche neben jeder Datei kannst du die Kopie jederzeit erstellen oder aktualisieren.
- Fehlen passende Cookies, melde dich im gewählten Browserprofil bei der jeweiligen Plattform an. Scheitert der Export, bleiben die bisherigen Dateien und Einstellungen erhalten. Pull verwendet zum Export das Python-Paket `yt-dlp`, das `start.sh` lokal installiert.
- Mit **Cookie-Datei** verwendest du die gespeicherte Kopie. **Ohne Anmeldung** oder **Servervorgabe** entfernt die zugehörige, von Pull erstellte Kopie. Eigene Dateien und über `PULL_YOUTUBE_COOKIES` oder `YTDLP_COOKIES` vorgegebene Pfade bleiben beim Profilwechsel geschützt.

Cookie-Dateien enthalten private Sitzungsdaten. Halte sie geheim und nimm sie nie in Git auf. Pull speichert die Kopien im Netscape-Format mit den Dateirechten `0600`. Das Dashboard zeigt nur den Dateistatus.

## Video und Audio

![Download mit Qualitätswahl, Ausschnitt und weiteren Optionen](docs/images/de/download.png)

Füge einen einzelnen Link ein und klicke **Analysieren**. Wähle eine Videoqualität bis 4K oder extrahiere MP3, M4A, Opus oder WAV. Unter **Ausschnitt & Optionen** kannst du Zeiten festlegen, framegenau schneiden, Kapitel, Cover und Untertitel einbetten oder bei YouTube SponsorBlock verwenden. **Download starten** legt den Auftrag an.

Die installierte yt-dlp-Version und der jeweilige Anbieter bestimmen, was verfügbar ist. Pull unterstützt unter anderem YouTube, TikTok, Vimeo und SoundCloud. Es verarbeitet einzelne Beiträge. Zwei Transfers können gleichzeitig laufen. Für eine neue Live-Aufnahme muss ein Platz frei sein.

## Livestreams

![Live-Analyse mit Qualität, Dauer und Start der Aufnahme](docs/images/de/live.png)

1. Wähle **Livestream** und gib einen YouTube-Link, einen Kanalnamen oder ein TikTok-Profil ein. Favoriten im **Live-Schnellstart** prüfen den aktuellen Stream mit einem Klick.
2. **Analysieren** prüft nur die Quelle. Bei einer laufenden Sendung erscheint **LIVE**. Wähle Qualität und **Ohne Limit**, eine Vorgabe oder **Eigene**. Nach 30 Minuten brauchst du eine neue Analyse.
3. **Aufnahme starten** öffnet das Studio. Der Server muss weiterlaufen, den Tab kannst du schließen. Bei einem Zeitlimit oder dem Ende der Sendung speichert Pull automatisch.

## Aufnahmestudio

![Aufnahmestudio mit Vorschau, Zeitleiste, Markierungen und Clip-Export](docs/images/de/studio.png)

Die Vorschau startet stumm mit einigen Sekunden Verzögerung. Pausieren und Zurückspulen beeinflussen nur die Wiedergabe. Mit **M** setzt du eine Marke, mit **I** und **O** die Grenzen eines Clips. Prüfe den Bereich mit **Auswahl abspielen** und wähle **Clip exportieren**. Die Aufnahme läuft weiter.

**Stoppen & speichern** schließt die Aufnahme als MP4 mit Bild und Ton ab. Dafür brauchst du vorübergehend Platz für Rohdaten und MP4. **Abbrechen** verwirft nach Bestätigung die laufende Aufnahme. Bereits exportierte Clips bleiben erhalten. Mit **Esc** verlässt du das Studio und öffnest es über die Auftragsliste wieder.

## Live-Clip

![Zeitbereich in der verfügbaren YouTube-Rückschau](docs/images/de/clip.png)

Bei YouTube kannst du während einer Sendung ohne eigene laufende Aufnahme eine Passage aus der verfügbaren Rückschau speichern. Ziehe die Griffe oder gib Start und Ende ab Sendebeginn in Sekunden, `MM:SS` oder `HH:MM:SS` ein. Die Schnellwahl für die letzten 30 Sekunden, eine Minute oder fünf Minuten folgt dem Livebild, bis du die Auswahl bearbeitest.

Das Zeitfenster hängt vom Sender ab. Im Studio kannst du auf das lokal aufgezeichnete Material ab Beginn deiner eigenen Aufnahme zurückgreifen, auch bei TikTok.

## Mediathek und Versand

![Mediathek mit fertigen Videos, Suche und Versand an ein Gerät](docs/images/de/library.png)

Suche nach Titel, Kanal oder Dateityp. Bei einem fertigen Video sendet **Senden** beziehungsweise **Aufs Galaxy** eine Kopie per Taildrop an das gewählte Gerät. Die lokale Datei bleibt erhalten. Erneuten Versand und Löschen bestätigst du gesondert.

Pull speichert den Listeneintrag als `.pull.json` neben der Datei und lädt ihn beim Neustart. Auch ältere Ordner mit genau einer fertigen Mediendatei werden erkannt. Sichere für einen Umzug das gesamte Download-Verzeichnis.

## Konfiguration

| Einstellung | Wirkung |
| --- | --- |
| `PORT` · `NO_BROWSER=1` | Lokaler Port, standardmäßig `3080`. Unterdrückt bei Bedarf das Öffnen des Browsers im Startskript. |
| `PULL_DOWNLOAD_ROOT` · `YTDLP_BIN` | Medienordner, standardmäßig `downloads/`, und optional ein eigener yt-dlp-Pfad. |
| `DOWNLOAD_PROXY` | Vorgabe im Format `http://127.0.0.1:PORT`. Auch `PULL_MEDIA_PROXY` und die Datei `~/.config/yt-dl-web/media-proxy` werden unterstützt. |
| `PULL_TAILSCALE_API_KEY_FILE` | Pfad zur privaten Schlüsseldatei. Standard ist `~/tail.txt`. |
| `PULL_TAILSCALE_SOCKET` | Eigener absoluter Pfad zum lokalen Taildrop-Socket. Sonst sucht Pull den Systemdienst und eigene Userspace-Dienste. Das vorhandene A52-Gateway hat Vorrang. |
| `PULL_YOUTUBE_COOKIES` | Eigene Cookie-Datei für YouTube. Die lokale Datei `youtube-cookies.txt` ist alternativ in der Oberfläche wählbar. |
| `YTDLP_COOKIES` · `YTDLP_COOKIES_FROM_BROWSER` | Cookie-Datei oder Browserprofil für andere Dienste, etwa `firefox` oder `chrome:Default`. |

Gespeicherte Servereinstellungen in `~/.config/yt-dl-web/routing.json` haben Vorrang vor den Startvorgaben. Pull beachtet `XDG_CONFIG_HOME`. Sprache, Favoriten und Download-Vorgaben speichert der jeweilige Browser. Betreibe das Dashboard ausschließlich auf einem vertrauenswürdigen lokalen Rechner. Es hat keine eigene Benutzeranmeldung.

### Fehler beheben und testen

- **Verbindung nicht bestätigt** · Prüfe, ob der aktuelle Pull-Server läuft. Starte ihn nach Abschluss aller Aufträge neu und lade die Seite neu. Bei einem VPN-Ausfall prüfe den lokalen Proxy und die Exit Node.
- **Netzwerkschutz nicht verfügbar** · Der geschützte Modus benötigt Linux auf x86-64 oder ARM64, Landlock ab ABI 4, seccomp-Benachrichtigungen und `pidfd_getfd`. Bei fehlender Unterstützung bleiben externe Programme gesperrt. In Containern bezeichnet `127.0.0.1` den eigenen Netzwerk-Namensraum. Pull wird direkt auf dem Host betrieben. Gib den Proxy nicht im LAN frei.
- **YouTube pausiert** · Pull erlaubt je eine parallele Analyse und Übertragung, mindestens zehn Sekunden Abstand und insgesamt 20 Starts pro Stunde. Analyse und Download zählen einzeln. Bei 429 oder Bot-Prüfung pausiert Pull sechs Stunden, bei 403 oder verweigertem Inhalt 30 Minuten. `GET /api/youtube-status` zeigt den Stand. Die Datei `.pull-youtube.json` erhält die Pause über Neustarts. Lokale Schnitte bleiben möglich.
- **Tests** · Führe `npm run check`, `npm test` und mit der eingerichteten Python-Umgebung `.venv/bin/python -m unittest discover -s test -p '*_test.py'` aus.

Nutze Pull nur für Inhalte, die du speichern darfst. Beachte die Bedingungen des jeweiligen Anbieters.
