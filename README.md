# Open in YouTube

A Spicetify extension that adds **Open in YouTube** and **Open in YouTube Music** to the track right-click menu.

No API key. No quota. No account.

![Context menu screenshot](preview.png)

---

## What it does

Right-click a track (or select several) and pick:

| Menu entry | Opens |
|---|---|
| Open in YouTube | `youtube.com/results?search_query=<artist> <title>` |
| Open in YouTube Music | `music.youtube.com/search?q=<artist> <title>` |

Works on the playing track, on rows in a playlist or album, and on a multi-selection (up to 8 tracks, one tab each).

## Why a search instead of a video link

Extensions that copy an exact video URL — like **Copy YouTube Link** — look up the video ID through the YouTube Data API. That means a Google Cloud project, an API key, and a quota: one `search.list` call costs 100 units, and the free tier is 10,000 units/day. That is roughly 100 right-clicks before the day's quota is gone and the extension shows *"API key missing"* or *"Quota exceeded"*.

This extension never calls Google. It builds a plain search URL, so it cannot run out of quota and needs no setup. The trade-off is that you land on a search page with the right query instead of on a specific video.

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
