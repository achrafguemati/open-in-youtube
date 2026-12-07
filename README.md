# Open in YouTube

A Spicetify extension that adds **Open in YouTube**, **Search in YouTube**, and **Copy YouTube Link** to the track right-click menu, matching the official music video directly on YouTube.

No API key. No quota. No account.

![Context menu screenshot](preview.png)

---

## What it does

Right-click a track (or select several) and pick:

- **Open in YouTube** — opens the matched YouTube video (`youtube.com/watch?v=...`) directly in your browser.
- **Search in YouTube** — opens YouTube search results for the track: `artist + title` for normal songs, or the bare show name for Spacetoon themes.
- **Copy YouTube Link** — copies the matched YouTube URL (or newline-separated URLs for multi-selection) to your clipboard.

Open in YouTube and Copy YouTube Link share the same matching engine:
- Prefers official music videos (including multilingual tags like `Clip Officiel`, `Video Oficial`, `Offizielles Video`, `Video Ufficiale`) and artist/VEVO channels, checks track duration similarity, and avoids Shorts, 1-hour loops, reactions, karaoke, and covers.
- Caches matches for the current session so repeat clicks or copying after opening happen instantly.
- Falls back cleanly to a YouTube search URL (`youtube.com/results?search_query=...`) if no direct match is available.
- Works on the playing track, on rows in a playlist or album, and on a multi-selection (up to 8 tracks, resolved in parallel).

## Why without a Google API key

Extensions that call the official YouTube Data API v3 require a Google Cloud project and API key, and each `search.list` call consumes 100 units out of the 10,000/day free quota (~100 clicks/day).

This extension uses Spotify's own track metadata together with a fallback pool of CORS-enabled Piped/Invidious search endpoints (falling back to a plain YouTube search URL if unreachable), so it needs zero setup and hits no Google API quota.

## How it reads track data

- If the track is currently playing, it uses the player state (no request at all).
- Otherwise it asks Spotify's own GraphQL endpoint (`getTrack`), the same one the client uses to render the page. No third-party service is involved.

Titles are cleaned before searching, so the standard streaming clutter does not poison the query:

```
"Life Is Good (feat. Drake)"   ->  "Life Is Good"
"Dior (From "The Movie")"      ->  "Dior"
"Song - Remastered 2011"       ->  "Song"
"Song [Official Video]"        ->  "Song"
```

Version markers that actually distinguish recordings are kept — `(Live at Wembley)` stays.

## Install

### Marketplace

Open Spicetify Marketplace → **Extensions** → search **Open in YouTube** → Install.

### Manual

```powershell
# 1. copy the file
Invoke-WebRequest -Uri "https://raw.githubusercontent.com/achrafguemati/open-in-youtube/main/open-in-youtube.js" `
  -OutFile "$env:APPDATA\spicetify\Extensions\open-in-youtube.js"

# 2. add it to the extension list (pipe-separated)
spicetify config extensions "marketplace-restore.js|open-in-youtube.js"

# 3. apply with Spotify closed
spicetify apply
```

Restart Spotify and right-click any track.

## Requirements

- Spicetify 2.x
- A Spotify desktop build that exposes `Spicetify.Platform.GraphQLLoader` (current Windows builds do)

If a future Spotify build changes the GraphQL definition names, the extension falls back to `getTrackName`, which still yields a title; only the artist is dropped from the query in that case.

## Removing

Uninstall from Marketplace, or delete `open-in-youtube.js` from `%APPDATA%\spicetify\Extensions` and drop it from the `extensions` value in `%APPDATA%\spicetify\config-xpui.ini`, then run `spicetify apply`.

## License

MIT
