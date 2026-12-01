// Open in YouTube — Spicetify extension
// Adds "Open in YouTube" and "Copy YouTube Link" to the track context menu,
// matching the official music video directly without any Google API key or quota.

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
    const REQUEST_TIMEOUT_MS = 4000;
    const CACHE_PREFIX = "open-in-youtube:v4:";
    const TRACK_URI = /^spotify:track:([A-Za-z0-9]{22})$/;
    const TRACK_DEFS = ["getTrack", "queryTrack", "fetchTrack", "track"];
    const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

    // Public CORS-enabled search backends (tried in sticky fastest-first order).
    const PROVIDERS = [
        { name: "piped-private-coffee", type: "piped", base: "https://api.piped.private.coffee" },
        { name: "piped-ducks-party", type: "piped", base: "https://pipedapi.ducks.party" },
        { name: "invidious-chocolatemoo", type: "invidious", base: "https://yt.chocolatemoo53.com" },
    ];

    let preferredProviderIdx = 0;
    const memoryCache = new Map();
    const inFlight = new Map();

    // Multilingual markers for official music videos and official audio releases.
    const OFFICIAL_MV_RE = /\b(?:official\s+(?:music\s+)?video|music\s+video|official\s+mv|m\/v|clip\s+officiel|vid[eé]o\s+officielle|v[ií]deo\s+oficial|videoclip\s+oficial|clipe\s+oficial|offizielles\s+(?:musik)?video|video\s+ufficiale|resmi\s+klip|oficjalny\s+teledysk)\b/i;
    const OFFICIAL_AUDIO_RE = /\b(?:official\s+(?:audio|visuali[sz]er)|audio\s+officiel|audio\s+oficial)\b/i;

    // Noise commonly appended to Spotify titles that hurts YouTube search matching.
    const NOISE = [
        /\s*\((?:official\s+)?(?:music\s+)?video\)/gi,
        /\s*\[(?:official|audio|lyrics?|visuali[sz]er|hd|hq|4k)[^\]]*\]/gi,
        /\s*[\(\[](?:feat|ft|featuring)\.?\s[^)\]]*[)\]]/gi,
        /\s*[\(\[](?:prod\.?|produced by)\s[^)\]]*[)\]]/gi,
        /\s*[\(\[](?:from|from the)\s+["'][^"']*["'][)\]]/gi,
        /\s*[\(\[](?:remaster(?:ed)?(?:\s+\d{4})?|radio edit|single version|album version|bonus track|mono|stereo)\)\]?/gi,
        /\s*-\s*(?:remaster(?:ed)?(?:\s+\d{4})?|radio edit|single version|album version|bonus track)\s*$/gi,
        /\s*[-–]\s*(?:feat|ft|featuring)\.?\s.*$/gi,
    ];

    function cleanTitle(title) {
        let out = String(title || "");
        for (const pattern of NOISE) out = out.replace(pattern, " ");
        return out.replace(/\s{2,}/g, " ").trim();
    }

    function normalizeText(value) {
        return String(value || "")
            .toLowerCase()
            .normalize("NFKD")
            .replace(/[\u0300-\u036f]/g, "")
            .replace(/[^a-z0-9\s]/g, " ")
            .replace(/\s+/g, " ")
            .trim();
    }

    function compactText(value) {
        return normalizeText(value).replace(/\s+/g, "");
    }

    function tokenize(value) {
        return normalizeText(value).split(" ").filter(function (w) { return w.length >= 2; });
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

        // Fast path: the track is currently playing, so no GraphQL request is needed.
        const current = Spicetify.Player && Spicetify.Player.data && Spicetify.Player.data.item;
        if (current && current.uri === uri && current.name) {
            const artists = (current.artists || [])
                .map(function (artist) { return artist && artist.name; })
                .filter(Boolean);
            const durMs = (current.duration && current.duration.milliseconds) || current.duration_ms || 0;
            return {
                name: current.name,
                artists: artists,
                durationSec: durMs > 0 ? Math.round(durMs / 1000) : 0,
            };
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
                const durMs = (track.duration && track.duration.totalMilliseconds) || 0;
                return {
                    name: track.name,
                    artists: readArtists(track),
                    durationSec: durMs > 0 ? Math.round(durMs / 1000) : 0,
                };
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
                if (track && track.name) {
                    return { name: track.name, artists: [], durationSec: 0 };
                }
            }
        } catch (error) {
            // Ignore and fail below.
        }

        return null;
    }

    function buildQueries(track) {
        const title = cleanTitle(track.name);
        if (!title) return [];
        const artists = (track.artists || []).filter(Boolean);
        const queries = [];
        const pushUnique = function (q) {
            const trimmed = q.replace(/\s{2,}/g, " ").trim();
            if (trimmed && queries.indexOf(trimmed) === -1) queries.push(trimmed);
        };

        if (artists.length >= 2) {
            pushUnique(artists.slice(0, 2).join(" ") + " " + title);
        }
        if (artists.length >= 1) {
            pushUnique(artists[0] + " " + title);
        }
        if (queries.length === 0) {
            pushUnique(title);
        }
        return queries;
    }

    function youtubeSearchUrl(query) {
        return "https://www.youtube.com/results?search_query=" + encodeURIComponent(query);
    }

    function youtubeWatchUrl(videoId) {
        return "https://www.youtube.com/watch?v=" + encodeURIComponent(videoId);
    }

    function extractVideoId(rawUrl, rawId) {
        if (rawId && VIDEO_ID_RE.test(rawId)) return rawId;
        if (typeof rawUrl === "string") {
            const match = /[?&]v=([A-Za-z0-9_-]{11})/.exec(rawUrl);
            if (match) return match[1];
        }
        return null;
    }

    function normalizeCandidates(providerType, payload) {
        const rawList = providerType === "invidious"
            ? (Array.isArray(payload) ? payload : [])
            : (payload && Array.isArray(payload.items) ? payload.items : []);

        const out = [];
        for (const item of rawList) {
            if (!item) continue;
            if (providerType === "piped" && item.type && item.type !== "stream") continue;
            if (providerType === "invidious" && item.type && item.type !== "video") continue;

            const videoId = extractVideoId(item.url, item.videoId);
            if (!videoId) continue;

            out.push({
                videoId: videoId,
                title: String(item.title || ""),
                uploader: String(item.uploaderName || item.author || ""),
                verified: Boolean(item.uploaderVerified || item.authorVerified),
                duration: Number(item.duration || item.lengthSeconds || 0),
                views: Number(item.views || item.viewCount || 0),
                isShort: Boolean(item.isShort),
            });
        }
        return out;
    }

    async function fetchFromProvider(provider, query) {
        const url = provider.type === "invidious"
            ? provider.base + "/api/v1/search?q=" + encodeURIComponent(query) + "&type=video"
            : provider.base + "/search?q=" + encodeURIComponent(query) + "&filter=videos";

        const controller = new AbortController();
        const timer = setTimeout(function () { controller.abort(); }, REQUEST_TIMEOUT_MS);
        try {
            const response = await fetch(url, { signal: controller.signal });
            if (response.status === 400) return { status: "empty", candidates: [] };
            if (!response.ok) return { status: "error", candidates: [] };
            const json = await response.json();
            const candidates = normalizeCandidates(provider.type, json);
            return candidates.length > 0
                ? { status: "ok", candidates: candidates }
                : { status: "empty", candidates: [] };
        } catch (error) {
            return { status: "error", candidates: [] };
        } finally {
            clearTimeout(timer);
        }
    }

    function isDisqualified(candidate, track) {
        if (candidate.isShort) return true;
        if (candidate.duration > 0 && candidate.duration < 35 && (!track.durationSec || track.durationSec > 50)) {
            return true;
        }
        if (candidate.duration > 1800 && (!track.durationSec || track.durationSec < 600)) {
            return true;
        }
        return false;
    }

    function scoreCandidate(candidate, track, rankIdx, maxBatchViews) {
        if (isDisqualified(candidate, track)) return -1000;

        const candTitleNorm = normalizeText(candidate.title);
        const candUploaderNorm = normalizeText(candidate.uploader);
        const candUploaderCompact = compactText(candidate.uploader);
        const trackTitleClean = cleanTitle(track.name);
        const trackTitleNorm = normalizeText(trackTitleClean);
        const rawTitleLower = String(track.name || "").toLowerCase();
        const titleLower = candidate.title.toLowerCase();
        const uploaderLower = candidate.uploader.toLowerCase();

        let score = Math.max(0, 20 - rankIdx) * 1.4;

        // 1. Track title similarity
        if (trackTitleNorm && candTitleNorm.includes(trackTitleNorm)) {
            score += 32;
        } else {
            const titleTokens = tokenize(trackTitleClean);
            if (titleTokens.length > 0) {
                let hits = 0;
                for (const tok of titleTokens) {
                    if (candTitleNorm.includes(tok)) hits++;
                }
                const ratio = hits / titleTokens.length;
                if (hits === 0) score -= 50;
                else score += Math.round(ratio * 26);
            }
        }

        // 2. Artist presence in title vs. channel authority (scored separately)
        const primaryArtist = (track.artists && track.artists[0]) || "";
        const primaryArtistNorm = normalizeText(primaryArtist);
        const primaryArtistCompact = compactText(primaryArtist);
        let uploaderMatchesArtist = false;

        if (primaryArtistNorm) {
            if (candTitleNorm.includes(primaryArtistNorm)) {
                score += 20;
            } else {
                const artistTokens = tokenize(primaryArtistNorm);
                if (artistTokens.some(function (t) { return candTitleNorm.includes(t); })) {
                    score += 8;
                }
            }

            uploaderMatchesArtist = Boolean(
                candUploaderNorm.includes(primaryArtistNorm) ||
                (primaryArtistCompact.length >= 4 && candUploaderCompact.includes(primaryArtistCompact)) ||
                (candUploaderCompact.length >= 4 && primaryArtistCompact.includes(candUploaderCompact))
            );
        }

        const isVevo = /vevo$/i.test(uploaderLower);
        const isTopic = /\s-\s*topic$/i.test(uploaderLower);

        if (uploaderMatchesArtist && candidate.verified) score += 26;
        else if (uploaderMatchesArtist) score += 18;
        else if (candidate.verified) score += 10;

        if (isVevo) score += 12;
        if (isTopic) score -= 10;

        // 3. Official music video vs. unverified reupload bait
        const hasOfficialMv = OFFICIAL_MV_RE.test(titleLower);
        const hasOfficialAudio = OFFICIAL_AUDIO_RE.test(titleLower);

        if (hasOfficialMv) {
            if (candidate.verified || uploaderMatchesArtist || isVevo) {
                score += 40;
            } else {
                // Unverified third-party channel claiming "Official video" (reupload bait)
                score += 10;
            }
        } else if (hasOfficialAudio) {
            score += 12;
        } else if (/\b(?:official|officiel|oficial)\b/i.test(titleLower)) {
            score += (candidate.verified || uploaderMatchesArtist) ? 20 : 8;
        }

        // 4. Absolute + relative view dominance across the search result set
        if (candidate.views > 0) {
            score += Math.min(12, Math.log10(Math.max(10, candidate.views)) * 1.4);
            if (maxBatchViews >= 50000) {
                const viewRatio = candidate.views / maxBatchViews;
                if (viewRatio >= 0.25) score += 10;
                else if (viewRatio >= 0.03) score += 4;
                else if (viewRatio < 0.005) score -= 14;
            }
        }

        // 5. Penalize non-music-video clutter unless the Spotify track itself has those words
        if (!/\b(?:cover|karaoke|instrumental|8d|slowed|reverb|nightcore|sped\s*up|bass\s*boosted|remix)\b/i.test(rawTitleLower)) {
            if (/\b(?:cover|karaoke|instrumental|reaction|reacts|tutorial|lesson|piano|guitar|8d|slowed|reverb|nightcore|sped\s*up|bass\s*boosted|parody|teaser|trailer|bootleg)\b/i.test(titleLower)) {
                score -= 36;
            }
        }
        if (!/\blive\b/i.test(rawTitleLower) && /\b(?:live\s+at|live\s+in|live\s+performance|concert|festival)\b/i.test(titleLower)) {
            score -= 22;
        }
        if (!/\blyric/i.test(rawTitleLower) && /\blyrics?\b/i.test(titleLower)) {
            score -= 16;
        }
        if (!/\bremix\b/i.test(rawTitleLower) && /\bremix\b/i.test(titleLower)) {
            score -= 20;
        }

        // 6. Duration closeness (allows music video intro/outro skits within ~45s)
        if (track.durationSec > 0 && candidate.duration > 0) {
            const diff = Math.abs(candidate.duration - track.durationSec);
            if (diff <= 15) score += 16;
            else if (diff <= 45) score += 9;
            else if (diff <= 120) score += 2;
            else if (diff > 180) score -= 22;
        }

        return score;
    }

    function pickBestVideo(candidates, track) {
        let maxBatchViews = 0;
        for (const c of candidates) {
            if (!isDisqualified(c, track) && c.views > maxBatchViews) {
                maxBatchViews = c.views;
            }
        }

        let best = null;
        let bestScore = -Infinity;
        for (let i = 0; i < candidates.length; i++) {
            const s = scoreCandidate(candidates[i], track, i, maxBatchViews);
            if (s > bestScore) {
                bestScore = s;
                best = candidates[i];
            }
        }
        return best && bestScore >= 10 ? best : null;
    }

    function getCachedUrl(id) {
        if (memoryCache.has(id)) return memoryCache.get(id);
        try {
            const stored = window.sessionStorage.getItem(CACHE_PREFIX + id);
            if (stored && stored.startsWith("https://www.youtube.com/watch?v=")) {
                memoryCache.set(id, stored);
                return stored;
            }
        } catch (error) {
            // Ignore storage errors.
        }
        return null;
    }

    function setCachedUrl(id, url) {
        memoryCache.set(id, url);
        try {
            window.sessionStorage.setItem(CACHE_PREFIX + id, url);
        } catch (error) {
            // Ignore quota errors.
        }
    }

    async function resolveDirectUrl(uri, track) {
        const id = trackId(uri);
        const queries = buildQueries(track);
        if (queries.length === 0) return null;
        const primaryQuery = queries[0];

        if (id) {
            const cached = getCachedUrl(id);
            if (cached) return cached;
            if (inFlight.has(id)) return inFlight.get(id);
        }

        const task = (async function () {
            const total = PROVIDERS.length;
            for (let offset = 0; offset < total; offset++) {
                const idx = (preferredProviderIdx + offset) % total;
                const provider = PROVIDERS[idx];
                let providerFailed = false;

                for (const query of queries) {
                    const result = await fetchFromProvider(provider, query);
                    if (result.status === "error") {
                        providerFailed = true;
                        break;
                    }
                    if (result.status === "empty") {
                        continue;
                    }

                    preferredProviderIdx = idx;
                    const match = pickBestVideo(result.candidates, track);
                    if (match) {
                        const watchUrl = youtubeWatchUrl(match.videoId);
                        if (id) setCachedUrl(id, watchUrl);
                        return watchUrl;
                    }
                    return youtubeSearchUrl(primaryQuery);
                }

                if (!providerFailed) {
                    // Provider responded cleanly with 0 results for every query variant.
                    preferredProviderIdx = idx;
                    return youtubeSearchUrl(primaryQuery);
                }
            }
            return youtubeSearchUrl(primaryQuery);
        })();

        if (id) {
            inFlight.set(id, task);
            task.finally(function () { inFlight.delete(id); });
        }
        return task;
    }

    async function resolveSelectedUrls(uris) {
        const selected = uris.slice(0, MAX_TRACKS);
        const urls = await Promise.all(selected.map(async function (uri) {
            try {
                const track = await readTrack(uri);
                if (!track) return null;
                return await resolveDirectUrl(uri, track);
            } catch (error) {
                console.error("[open-in-youtube] resolve failed for " + uri, error);
                return null;
            }
        }));

        const validUrls = urls.filter(Boolean);
        if (validUrls.length === 0) {
            Spicetify.showNotification("Could not read the selected track", true);
            return null;
        }
        return validUrls;
    }

    async function copyText(text) {
        try {
            if (Spicetify.Platform && Spicetify.Platform.ClipboardAPI && typeof Spicetify.Platform.ClipboardAPI.copy === "function") {
                await Spicetify.Platform.ClipboardAPI.copy(text);
                return true;
            }
        } catch (error) {
            // Fall through to navigator.clipboard / textarea fallback.
        }

        try {
            if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
                await navigator.clipboard.writeText(text);
                return true;
            }
        } catch (error) {
            // Fall through to textarea fallback (handles async focus loss).
        }

        const area = document.createElement("textarea");
        area.value = text;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        try {
            area.select();
            return document.execCommand("copy");
        } catch (error) {
            return false;
        } finally {
            document.body.removeChild(area);
        }
    }

    async function openInYouTube(uris) {
        const validUrls = await resolveSelectedUrls(uris);
        if (!validUrls) return;

        for (const url of validUrls) {
            window.open(url);
        }

        if (uris.length > MAX_TRACKS) {
            Spicetify.showNotification("Opened " + MAX_TRACKS + " of " + uris.length + " tracks");
        }
    }

    async function copyYouTubeLink(uris) {
        const validUrls = await resolveSelectedUrls(uris);
        if (!validUrls) return;

        const copied = await copyText(validUrls.join("\n"));
        if (!copied) {
            Spicetify.showNotification("Failed to copy YouTube link", true);
            return;
        }

        if (validUrls.length === 1) {
            Spicetify.showNotification("YouTube link copied");
        } else if (uris.length > MAX_TRACKS) {
            Spicetify.showNotification("Copied " + validUrls.length + " of " + uris.length + " YouTube links");
        } else {
            Spicetify.showNotification("Copied " + validUrls.length + " YouTube links");
        }
    }

    const onlyTracks = function (uris) {
        return uris.length > 0 && uris.every(function (uri) { return TRACK_URI.test(uri); });
    };

    const YT_ICON =
        '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">' +
        '<path d="M21.6 7.2a2.8 2.8 0 0 0-2-2C17.9 4.8 12 4.8 12 4.8s-5.9 0-7.6.4a2.8 2.8 0 0 0-2 2A29 29 0 0 0 2 12a29 29 0 0 0 .4 4.8 ' +
        'a2.8 2.8 0 0 0 2 2c1.7.4 7.6.4 7.6.4s5.9 0 7.6-.4a2.8 2.8 0 0 0 2-2A29 29 0 0 0 22 12a29 29 0 0 0-.4-4.8zM10 15.5v-7l6 3.5-6 3.5z"/>' +
        "</svg>";

    const COPY_ICON =
        '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">' +
        '<path d="M16 1H4a2 2 0 0 0-2 2v14h2V3h12V1zm3 4H8a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2zm0 16H8V7h11v14z"/>' +
        "</svg>";

    try {
        new Spicetify.ContextMenu.Item(
            "Open in YouTube",
            openInYouTube,
            onlyTracks,
            YT_ICON
        ).register();

        new Spicetify.ContextMenu.Item(
            "Copy YouTube Link",
            copyYouTubeLink,
            onlyTracks,
            COPY_ICON
        ).register();

        window[GUARD_KEY] = true;
        console.log("[open-in-youtube] loaded");
    } catch (error) {
        console.error("[open-in-youtube] failed to register", error);
    }
})();
