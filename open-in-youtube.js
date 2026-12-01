// Open in YouTube — Spicetify extension
// Adds "Open in YouTube" and "Open in YouTube Music" to the track context menu.
// No API key, no quota, no account. One GraphQL read per click.

(function OpenInYouTube() {
    "use strict";

    const GUARD_KEY = "__openInYouTubeRegistered";
    if (window[GUARD_KEY]) {
        return;
    }

    if (!Spicetify || !Spicetify.ContextMenu) {
        setTimeout(OpenInYouTube, 200);
        return;
    }
    if (!Spicetify.Platform || !Spicetify.Platform.GraphQLLoader) {
        setTimeout(OpenInYouTube, 200);
        return;
    }

    const MAX_TRACKS = 8;
    const TRACK_URI = /^spotify:track:([A-Za-z0-9]{22})$/;
    const TRACK_DEFS = ["getTrack", "queryTrack", "fetchTrack", "track"];

    // Noise commonly appended to track titles that ruins a YouTube search.
    const NOISE = [
        /\s*\((?:official\s+)?(?:music\s+)?video\)/gi,
        /\s*\[(?:official|audio|lyrics?|visuali[sz]er|hd|hq|4k)[^\]]*\]/gi,
        /\s*[\(\[](?:feat|ft|featuring)\.?\s[^)\]]*[)\]]/gi,
        /\s*[\(\[](?:prod\.?|produced by)\s[^)\]]*[)\]]/gi,
        /\s*[\(\[](?:from|from the)\s+["'][^"']*["'][)\]]/gi,
        /\s*[\(\[](?:remaster(?:ed)?(?:\s+\d{4})?|live|radio edit|single version|album version|bonus track|mono|stereo)\)\]?/gi,
        /\s*-\s*(?:remaster(?:ed)?(?:\s+\d{4})?|live|radio edit|single version|album version|bonus track)\s*$/gi,
        /\s*[-–]\s*(?:feat|ft|featuring)\.?\s.*$/gi,
    ];

    function cleanTitle(title) {
        let out = String(title || "");
        for (const pattern of NOISE) out = out.replace(pattern, " ");
        return out.replace(/\s{2,}/g, " ").trim();
    }

    function trackId(uri) {
        const match = TRACK_URI.exec(uri);
        return match ? match[1] : null;
    }

    function pushName(list, value) {
        if (value && list.indexOf(value) === -1) list.push(value);
    }

    function readArtists(track) {
        const names = [];

        const groups = [
            track.firstArtist && track.firstArtist.items,
            track.otherArtists && track.otherArtists.items,
            Array.isArray(track.artists) ? track.artists : null,
            track.artists && track.artists.items,
        ];

        for (const group of groups) {
            if (!Array.isArray(group)) continue;
            for (const artist of group) {
                if (!artist) continue;
                pushName(names, (artist.profile && artist.profile.name) || artist.name);
            }
        }

        if (names.length === 0 && track.firstArtist && track.firstArtist.profile) {
            pushName(names, track.firstArtist.profile.name);
        }

        return names;
    }

    async function readTrack(uri) {
        if (!trackId(uri)) return null;

        // Fast path: the track is already playing, so no request is needed.
        const current = Spicetify.Player && Spicetify.Player.data && Spicetify.Player.data.item;
        if (current && current.uri === uri && current.name) {
            const artists = (current.artists || [])
                .map(function (artist) { return artist && artist.name; })
                .filter(Boolean);
            return { name: current.name, artists: artists };
        }

        const definitions = (Spicetify.GraphQL && Spicetify.GraphQL.Definitions) || {};

        for (const defName of TRACK_DEFS) {
            const definition = definitions[defName];
            if (!definition) continue;
            try {
                const response = await Spicetify.Platform.GraphQLLoader(definition, { uri: uri });
                const data = response && response.data;
                if (!data) continue;
                const track = data.trackUnion || data.track || data.trackV2 || data.track_v2;
                if (!track || !track.name) continue;
                return { name: track.name, artists: readArtists(track) };
            } catch (error) {
                // Definition exists but does not accept this shape — try the next one.
            }
        }

        // Last resort: a title-only definition.
        try {
            const nameDef = definitions.getTrackName;
            if (nameDef) {
                const response = await Spicetify.Platform.GraphQLLoader(nameDef, { uri: uri });
                const track = response && response.data && response.data.trackUnion;
                if (track && track.name) return { name: track.name, artists: [] };
            }
        } catch (error) {
            // Ignore and fail below.
        }

        return null;
    }

    function buildQuery(track) {
        const title = cleanTitle(track.name);
        const artists = (track.artists || []).join(", ");
        return [artists, title].filter(Boolean).join(" ").trim();
    }

    const youtubeSearch = function (query) {
        return "https://www.youtube.com/results?search_query=" + encodeURIComponent(query);
    };

    const youtubeMusicSearch = function (query) {
        return "https://music.youtube.com/search?q=" + encodeURIComponent(query);
    };

    async function openIn(uris, buildUrl) {
        const selected = uris.slice(0, MAX_TRACKS);
        const queries = [];

        for (const uri of selected) {
            let track = null;
            try {
                track = await readTrack(uri);
            } catch (error) {
                console.error("[open-in-youtube] read failed for " + uri, error);
            }
            if (!track) continue;
            const query = buildQuery(track);
            if (query) queries.push(query);
        }

        if (queries.length === 0) {
            Spicetify.showNotification("Could not read the selected track", true);
            return;
        }

        for (const query of queries) {
            window.open(buildUrl(query));
        }

        if (uris.length > MAX_TRACKS) {
            Spicetify.showNotification("Opened " + MAX_TRACKS + " of " + uris.length + " tracks");
        }
    }

    const onlyTracks = function (uris) {
        return uris.length > 0 && uris.every(function (uri) { return TRACK_URI.test(uri); });
    };

    const ICON =
        '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">' +
        '<path d="M21.6 7.2a2.8 2.8 0 0 0-2-2C17.9 4.8 12 4.8 12 4.8s-5.9 0-7.6.4a2.8 2.8 0 0 0-2 2A29 29 0 0 0 2 12a29 29 0 0 0 .4 4.8 ' +
        'a2.8 2.8 0 0 0 2 2c1.7.4 7.6.4 7.6.4s5.9 0 7.6-.4a2.8 2.8 0 0 0 2-2A29 29 0 0 0 22 12a29 29 0 0 0-.4-4.8zM10 15.5v-7l6 3.5-6 3.5z"/>' +
        "</svg>";

    try {
        new Spicetify.ContextMenu.Item(
            "Open in YouTube",
            function (uris) { openIn(uris, youtubeSearch); },
            onlyTracks,
            ICON
        ).register();

        new Spicetify.ContextMenu.Item(
            "Open in YouTube Music",
            function (uris) { openIn(uris, youtubeMusicSearch); },
            onlyTracks,
            ICON
        ).register();

        window[GUARD_KEY] = true;
        console.log("[open-in-youtube] loaded");
    } catch (error) {
        console.error("[open-in-youtube] failed to register", error);
    }
})();
