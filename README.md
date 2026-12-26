# Ab in die Sonne

Web-App, die Tage findet, an denen es am Startort trüb und in den Bergen rund um den Bodensee sonnig ist.

Starten: `python3 -m http.server 8123` im Projektordner, dann http://localhost:8123 öffnen.

- `app.js`: Wetterdaten, Nebelobergrenze, Bewertung (`RULE`), Karte. `?jetzt=07:00` simuliert eine Uhrzeit am heutigen Tag
- `places.js`: Ziele, Bahn- und Fährpreise (Stand 26.12.2026)
- `photos.js`: Fotos von Wikimedia Commons mit Urheber und Lizenz
- `alps.js`: Gipfel, Täler und Pässe für die Karte

Dienste: Open-Meteo, OSRM, OpenFreeMap, Mapterhorn
