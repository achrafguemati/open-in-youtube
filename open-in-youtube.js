// Open in YouTube — Spicetify extension
// Adds "Open in YouTube", "Search in YouTube" and "Copy YouTube Link" to the
// track context menu, matching the official music video directly without any
// Google API key or quota.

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
    const CACHE_PREFIX = "open-in-youtube:v11:";
    const TRACK_URI = /^spotify:track:([A-Za-z0-9]{22})$/;
    const TRACK_DEFS = ["getTrack", "queryTrack", "fetchTrack", "track"];
    const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

    // Public CORS-enabled search backends (tried in sticky fastest-first order).
    const PROVIDERS = [
        { name: "piped-private-coffee", type: "piped", base: "https://api.piped.private.coffee" },
        { name: "piped-ducks-party", type: "piped", base: "https://pipedapi.ducks.party" },
        { name: "invidious-choco", type: "invidious", base: "https://yt.chocolatemoo53.com" },
    ];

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

    // Uploads that are not the song itself: scenes, sketches, montages, etc.
    const CLIP_MARKERS = [
        "ذكريات", "سكيتش", "كشف", "تحولات", "مشهد", "مشاهد", "مقطع", "مقاطع",
        "لقطات", "حلقه", "حلقة", "حلقات", "الحلقه", "الحلقة", "برنامج", "لقاء",
        "كواليس", "اعلان", "إعلان", "تيزر", "فاصل", "مواعيد", "تشاهدون", "تحدي",
        "مقتطف", "ميدلي", "medley", "dance mix", "ريمكس", "remix", "challenge",
        "compilation", "بدون موسيقي", "بدون موسيقى", "كاريوكي", "karaoke",
        "مسرعه", "مسرعة", "بطيئه", "بطيئة",
        // Scene/moment cuts, recaps and re-encoded audio are not the song.
        "لحظة", "ملخص", "slowed", "reverb", "8d", "nightcore", "cover", "راب",
    ];

    // Words that signal a real song/theme upload.
    const SONG_MARKERS = [
        "اغنيه", "اغنية", "أغنية", "شاره", "شارة", "مقدمه", "مقدمة", "opening",
        "intro", "official audio", "official video", "official lyric", "lyrics",
        "كلمات", "vevo", "topic", "song",
    ];

    // Different instalments of the same franchise are different songs.
    const SEQUEL_MARKERS = [
        "زد", "كاي", "z", "kai", "سوبر", "super", "gt", "شيبودن", "shippuden",
        "الموسم", "موسم", "season", "بروثيرود", "brotherhood", "جديد", "جديده", "new",
    ];

    // Words that decorate a song title but do not change which song it is.
    const DECORATION_WORDS = new Set([
        "شاره", "بدايه", "نهايه", "اغنيه", "مع", "الكلمات", "كلمات", "بدون",
        "موسيقي", "official", "audio", "video", "lyrics", "lyric", "clip",
        "opening", "intro", "ending", "ost", "hd", "hq", "4k", "remaster",
        "remastered", "version", "clean", "explicit", "سبيس", "تون", "سبيستون",
        "spacetoon", "كرتون", "انمي", "anime", "tv", "full", "song", "track",
        "topic", "vevo", "music", "قناه", "channel", "حفله", "live", "لايف",
        "concert", "من", "في", "علي", "الي", "و", "the", "a", "of", "and",
        "feat", "ft", "with", "اصلي", "اصليه", "رسمي", "رسميه", "كامل", "كامله",
        "قديم", "قديمه", "جديد", "جديده", "new",
    ].map(function (w) { return normalizeText(w); }));

    function stemWord(word) {
        var s = String(word || "");
        if (s.length > 3 && s.startsWith("ال")) s = s.slice(2);
        if (s.length > 4 && s.endsWith("ات")) s = s.slice(0, -2);
        if (s.length > 3 && s.endsWith("ه")) s = s.slice(0, -1);
        return s;
    }

    // Title matching only folds the plural/singular difference. The definite
    // article stays significant here, otherwise "محقق كونان" would start
    // matching "المحقق كونان" and could promote a lyrics montage.
    function pluralStem(word) {
        var s = String(word || "");
        if (s.length > 4 && s.endsWith("ات")) s = s.slice(0, -2);
        if (s.length > 3 && s.endsWith("ه")) s = s.slice(0, -1);
        return s;
    }

    function cleanTitle(title) {
        var out = String(title || "");
        // Drop a leading "(Live)" marker so search uses the bare song name.
        out = out.replace(/^\s*[\[\(]\s*(?:live|لايف|حفلة|حفله|حفل|concert)(?:\s+(?:version|edit|recording|session))?\s*[\]\)]\s*/i, "");
        for (const pattern of NOISE) out = out.replace(pattern, " ");
        return out.replace(/\s{2,}/g, " ").trim();
    }

    function normalizeText(value) {
        return String(value || "")
            .normalize("NFKD")
            .replace(/[\u0300-\u036f]/g, "")
            .toLowerCase()
            // Fold Arabic so hamza/alef/ya/ta-marbuta variants compare equal.
            .replace(/[\u064B-\u065F\u0670]/g, "")
            .replace(/\u0640/g, "")
            .replace(/[أإآٱ]/g, "ا")
            .replace(/ى/g, "ي")
            .replace(/ة/g, "ه")
            .replace(/ؤ/g, "و")
            .replace(/ئ/g, "ي")
            .replace(/ء/g, "")
            .replace(/[^a-z0-9\u0600-\u06FF\u0400-\u04FF\s]/g, " ")
            .replace(/\s+/g, " ")
            // Transliterations of foreign titles vary ("وان بيس" / "ون بيس").
            // Fold the standalone token only, so normal words are untouched.
            .replace(/(^|\s)وان(?=\s|$)/g, "$1ون")
            .trim();
    }

    function compactText(value) {
        return normalizeText(value).replace(/\s+/g, "");
    }

    // YouTube often uploads a theme under its singular name while Spotify uses
    // the plural: "حكايات فرحان" on Spotify, "حكاية فرحان" on YouTube.
    function singularizeArabicTitle(title) {
        return String(title || "").replace(/([\u0600-\u06FF]{3,})ات(?=\s|$)/g, "$1ة");
    }

    // The candidate title names the same work even when one side uses a plural
    // or another Arabic inflection. Extra words are handled separately by the
    // theme cleanliness check.
    function titleMatchesTarget(title, target) {
        const t = normalizeText(title);
        const g = normalizeText(target);
        if (!g) return false;
        if (t === g || t.startsWith(g + " ") || t.endsWith(" " + g)) return true;
        const targetWords = g.split(" ").filter(function (w) { return w.length >= 2; });
        if (!targetWords.length) return false;
        const stems = new Set(t.split(" ").filter(Boolean).map(pluralStem));
        return targetWords.every(function (w) { return stems.has(pluralStem(w)); });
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

    function bareTitleQueries(track) {
        const title = cleanTitle(track.name);
        if (!title) return [];
        const out = [title];
        const singular = singularizeArabicTitle(title);
        if (singular !== title) {
            out.push(singular);
        }
        return out;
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
        // Always keep the bare title as a fallback: YouTube ranks the official
        // theme first for it, and artist words can hide the real video.
        for (const bare of bareTitleQueries(track)) pushUnique(bare);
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
                channelId: parseChannelId(
                    String((providerType === "invidious" ? item.authorId : item.uploaderUrl) || "")
                ),
                verified: Boolean(item.uploaderVerified || item.authorVerified),
                duration: Number(item.duration || item.lengthSeconds || 0),
                views: Number(item.views || item.viewCount || 0),
                isShort: Boolean(item.isShort),
                rank: out.length,
            });
        }
        return out;
    }

    // A channel name alone can be faked. Subscriber counts (cached) separate a
    // real artist profile from a throwaway look-alike account.
    const channelSubsCache = new Map();
    const CHANNEL_SUBS_TTL = 6 * 60 * 60 * 1000;

    function parseChannelId(raw) {
        const match = /UC[\w-]{20,}/.exec(String(raw || ""));
        return match ? match[0] : "";
    }

    function extractChannelId(candidate) {
        return candidate.channelId ||
            parseChannelId(candidate.uploaderUrl || candidate.authorId || "");
    }

    async function fetchJsonWithTimeout(url, timeoutMs) {
        const controller = new AbortController();
        const timer = setTimeout(function () { controller.abort(); }, timeoutMs);
        try {
            const response = await fetch(url, { signal: controller.signal });
            if (!response.ok) throw new Error("HTTP " + response.status);
            return await response.json();
        } finally {
            clearTimeout(timer);
        }
    }

    // The official Spacetoon channel's auto-generated "Songs" playlist. Search
    // providers routinely hide these uploads, yet they are the reference
    // version of a Spacetoon theme ("ون بيس", "أدغال الديجيتال", "ريمي").
    const SPACETOON_CHANNEL_ID = "UCuQKih3Ac3NABADQKQdeV6A";
    const SPACETOON_SONGS_PLAYLIST = "PLbwI0LE0f2MGGf4-6FKuKXBCpvceLNjV8";
    const SPACETOON_CATALOG_TTL = 24 * 60 * 60 * 1000;
    const SPACETOON_CATALOG_KEY = "open-in-youtube:spacSongs:v2";
    let spacetoonCatalog = null;
    let spacetoonCatalogAt = 0;
    let spacetoonCatalogPromise = null;

    async function loadSpacetoonCatalog() {
        if (spacetoonCatalog && Date.now() - spacetoonCatalogAt < SPACETOON_CATALOG_TTL) {
            return spacetoonCatalog;
        }
        if (spacetoonCatalogPromise) return spacetoonCatalogPromise;
        spacetoonCatalogPromise = (async function () {
            try {
                const cached = JSON.parse(window.localStorage.getItem(SPACETOON_CATALOG_KEY) || "null");
                if (Array.isArray(cached && cached.items) && cached.items.length &&
                    Date.now() - (Number(cached.at) || 0) < SPACETOON_CATALOG_TTL) {
                    spacetoonCatalog = cached.items;
                    spacetoonCatalogAt = Number(cached.at) || 0;
                    return spacetoonCatalog;
                }
            } catch (error) {
                // Ignore broken cache entries.
            }
            const reads = PROVIDERS
                .filter(function (provider) { return provider.type === "invidious"; })
                .map(async function (provider) {
                    const data = await fetchJsonWithTimeout(
                        provider.base + "/api/v1/playlists/" + SPACETOON_SONGS_PLAYLIST + "?fields=title,videos",
                        8000
                    );
                    const videos = Array.isArray(data && data.videos) ? data.videos : [];
                    const items = videos
                        .filter(function (video) {
                            return video && video.videoId && video.type !== "playlist";
                        })
                        .map(function (video, index) {
                            return {
                                videoId: video.videoId,
                                title: video.title || "",
                                uploader: video.author || "Spacetoon",
                                channel: video.author || "Spacetoon",
                                channelId: parseChannelId(video.authorId) || SPACETOON_CHANNEL_ID,
                                verified: true,
                                duration: Number(video.lengthSeconds) || 0,
                                views: 0,
                                rank: 200 + index,
                                catalog: true,
                            };
                        });
                    if (!items.length) throw new Error("Empty Spacetoon catalog");
                    return items;
                });
            const items = await Promise.any(reads);
            spacetoonCatalog = items;
            spacetoonCatalogAt = Date.now();
            try {
                window.localStorage.setItem(
                    SPACETOON_CATALOG_KEY,
                    JSON.stringify({ items: items, at: spacetoonCatalogAt })
                );
            } catch (error) {
                // Storage is only a speed-up.
            }
            return items;
        })();
        spacetoonCatalogPromise.finally(function () { spacetoonCatalogPromise = null; });
        return await spacetoonCatalogPromise;
    }

    // Playlist entries carry no view count. This public counter answers in
    // ~100 ms and lets the most watched official upload win among parts.
    const viewCountCache = new Map();
    const VIEW_COUNT_TTL = 6 * 60 * 60 * 1000;

    async function fetchVideoViewCount(videoId) {
        if (!videoId) return 0;
        const cached = viewCountCache.get(videoId);
        if (cached && Date.now() - cached.at < VIEW_COUNT_TTL) return cached.views;
        try {
            const data = await fetchJsonWithTimeout(
                "https://returnyoutubedislikeapi.com/votes?videoId=" + encodeURIComponent(videoId),
                2200
            );
            const views = Number(data && data.viewCount);
            if (!Number.isFinite(views) || views < 0) throw new Error("No view count");
            viewCountCache.set(videoId, { views: views, at: Date.now() });
            return views;
        } catch (error) {
            viewCountCache.set(videoId, { views: 0, at: Date.now() - VIEW_COUNT_TTL / 2 });
            return 0;
        }
    }

    async function mergeThemeCatalogCandidates(byId, track) {
        if (!isThemeTrack(track)) return;
        const targetTitle = normalizeText(cleanTitle(track.name));
        const targetSec = Number(track.durationSec) || 0;
        const catalog = await loadSpacetoonCatalog().catch(function () { return []; });
        const matches = (catalog || []).filter(function (candidate) {
            if (!titleMatchesTarget(candidate.title, targetTitle)) return false;
            if (isClipUpload(candidate, targetTitle)) return false;
            if (isThemeCoverUpload(candidate)) return false;
            if (hasMismatchedEdition(candidate.title, targetTitle)) return false;
            if (extraThemeTitleWords(candidate.title, targetTitle, track.artists).length) return false;
            if (!durationNearTarget(candidate, track, 30)) return false;
            if (PART_MARKER_RE.test(targetTitle) && hasMismatchedVersion(candidate, targetTitle)) {
                return false;
            }
            return true;
        });
        matches.sort(function (a, b) {
            const da = targetSec ? Math.abs((a.duration || 0) - targetSec) : 0;
            const db = targetSec ? Math.abs((b.duration || 0) - targetSec) : 0;
            return da - db;
        });
        await Promise.all(matches.slice(0, 4).map(async function (candidate) {
            const existing = byId.get(candidate.videoId);
            if (existing && Number(existing.views) > 0) return;
            const views = await fetchVideoViewCount(candidate.videoId);
            if (!(views > 0)) return;
            const entry = existing || candidate;
            entry.views = views;
            if (!existing) byId.set(candidate.videoId, entry);
        }));
        for (let i = 0; i < matches.length; i++) {
            if (!byId.has(matches[i].videoId)) byId.set(matches[i].videoId, Object.assign({}, matches[i]));
        }
    }

    async function fetchChannelSubs(channelId) {
        if (!channelId) return null;
        const cached = channelSubsCache.get(channelId);
        if (cached && Date.now() - cached.at < CHANNEL_SUBS_TTL) return cached.value;
        const reads = PROVIDERS.map(async function (provider) {
            const invidious = provider.type === "invidious";
            const data = await fetchJsonWithTimeout(
                provider.base + (invidious ? "/api/v1/channels/" : "/channel/") + channelId,
                2000
            );
            const subs = Number(invidious ? data?.subCount : data?.subscriberCount);
            if (!(Number.isFinite(subs) && subs >= 0)) throw new Error("no subs");
            return subs;
        });
        try {
            const subs = await Promise.any(reads);
            channelSubsCache.set(channelId, { value: subs, at: Date.now() });
            return subs;
        } catch (error) {
            channelSubsCache.set(channelId, { value: null, at: Date.now() });
            return null;
        }
    }

    // Only artist-named channels need this, and only when YouTube has not
    // already verified them. Cap the lookups so a search never waits on many
    // channels.
    async function attachChannelSubs(candidates, track) {
        if (isThemeTrack(track)) return;
        const ids = new Set();
        for (const candidate of candidates) {
            if (candidate.verified) continue;
            if (!isArtistChannel(candidate, track)) continue;
            const channelId = extractChannelId(candidate);
            if (channelId) ids.add(channelId);
            if (ids.size >= 4) break;
        }
        if (!ids.size) return;
        const values = new Map();
        const lookup = Promise.all(
            Array.from(ids).map(async function (channelId) {
                values.set(channelId, await fetchChannelSubs(channelId));
            })
        );
        await Promise.race([
            lookup,
            new Promise(function (resolve) { setTimeout(resolve, 1200); }),
        ]);
        for (const candidate of candidates) {
            const channelId = extractChannelId(candidate);
            if (channelId && values.has(channelId)) {
                candidate.channelSubs = values.get(channelId);
            }
        }
    }

    // Topic channels are generated by YouTube and verified channels are
    // confirmed by it. Any other channel claiming the artist's name needs a
    // real audience; a handful of subscribers is a look-alike and loses to the
    // most-viewed song.
    function channelLooksReal(candidate) {
        const channel = normalizeText(candidate.channel || candidate.uploader || "");
        if (/(?:^|\s)topic$/.test(channel)) return true;
        if (candidate.verified) return true;
        const subs = Number(candidate.channelSubs);
        return Number.isFinite(subs) && subs >= 1000;
    }

    async function fetchFromProvider(provider, query, filter) {
        const requestedFilter = filter || "videos";
        const url = provider.type === "invidious"
            ? provider.base + "/api/v1/search?q=" + encodeURIComponent(query) + "&type=video"
            : provider.base + "/search?q=" + encodeURIComponent(query) + "&filter=" + requestedFilter;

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

    // "الجزء"/"الموسم" variants are different songs. For a base theme, use the
    // first song in the search list, in YouTube order. This includes instalment
    // uploads: whatever the list shows first is the version people mean. A
    // specific instalment track keeps the normal scoring so that part wins.
    const PART_MARKER_RE = /الجز|الموسم|موسم|season|part/i;

    // "شارة النهاية" is a different song from "شارة البداية", yet both reduce
    // to the show name once the labels are dropped, so the closing theme used
    // to beat the real opening.
    const ENDING_EDITION_RE = /(?:^|\s)(?:النهايه|نهايه|نهاية|النهاية|ending|end)(?:\s|$)/i;

    function hasMismatchedEdition(title, targetTitle) {
        const cand = normalizeText(title);
        const target = normalizeText(targetTitle);
        return ENDING_EDITION_RE.test(cand) && !ENDING_EDITION_RE.test(target);
    }

    function hasMarker(text, markers) {
        for (const marker of markers) {
            const norm = normalizeText(marker);
            if (norm && text.includes(norm)) return true;
        }
        return false;
    }

    function isSongUpload(candidate) {
        const title = normalizeText(candidate.title);
        const channel = normalizeText(candidate.uploader);
        return hasMarker(title, SONG_MARKERS) || hasMarker(channel, SONG_MARKERS);
    }

    function isClipUpload(candidate, targetTitle) {
        const title = normalizeText(candidate.title);
        const channel = normalizeText(candidate.uploader);
        for (const marker of CLIP_MARKERS) {
            const norm = normalizeText(marker);
            if (norm && !targetTitle.includes(norm) &&
                (title.includes(norm) || channel.includes(norm))) {
                return true;
            }
        }
        return false;
    }

    // A theme upload counts as the song itself when it is marked as a song
    // (شارة/أغنية/opening…), comes from an official Spacetoon/Tarek channel,
    // carries theme wording in its title, or is titled exactly like the theme.
    // Scene clips, recaps and interviews are not songs even when they name the show.
    function isThemeSongUpload(candidate, targetTitle) {
        return (
            isSongUpload(candidate) ||
            hasThemeContext(candidate.title) ||
            isSpacetoonChannel(candidate) ||
            isTarekChannel(candidate) ||
            (targetTitle && normalizeText(candidate.title) === targetTitle)
        );
    }

    function isThemeTrack(track) {
        const artists = (track.artists || []).map(normalizeText);
        return artists.some(function (artist) {
            return artist.includes("spacetoon") ||
                artist.includes("سبيستون") ||
                artist.includes("سبيس تون");
        });
    }

    // Anime rap/cover channels title their uploads with the real show name, so
    // title matching alone cannot tell them apart. For a theme track, a title
    // or channel that combines "anime" with a cover/adaptation marker is not
    // the real opening.
    const THEME_COVER_MARKERS = new Set([
        "rap", "cover", "covers", "remix", "reggae", "lofi", "piano",
        "instrumental", "karaoke", "nightcore", "slowed", "reverb", "8d",
        "tribute", "parody", "fanmade",
    ]);

    function isThemeCoverUpload(candidate) {
        const text = normalizeText(
            (candidate.channel || candidate.uploader || "") + " " + (candidate.title || "")
        );
        const words = new Set(text.split(" ").filter(Boolean));
        if (!words.has("anime")) return false;
        for (const marker of THEME_COVER_MARKERS) {
            if (words.has(marker)) return true;
        }
        return false;
    }

    // Words that appear in theme uploads but do not name another song:
    // "الجزء الثاني", "شارة العمل", "opening", "TV size", ...
    const THEME_FILLER_WORDS = new Set([
        "جز", "اول", "اولي", "ثاني", "ثانيه", "ثالث", "ثالثه",
        "رابع", "رابعه", "خامس", "خامسه", "سادس", "اخير", "اخيره",
        "عمل", "نسخه", "كورس", "part", "season", "version", "opening",
        "ending", "theme", "ost", "op", "ed", "tv", "size", "ver",
        "vol", "volume", "first", "second", "third", "fourth", "fifth",
        "final", "last",
    ].map(function (w) { return normalizeText(w); }));

    // Significant words a candidate adds to the show title. A clean theme
    // upload is the show name (plus artist, decoration, or instalment words).
    // Anything else ("دروب ريمي", "أمي كم أهواها") is another song. Channel
    // names are not trusted: a fan channel can smuggle its own name into the
    // title and make a different song look clean.
    function extraThemeTitleWords(title, targetTitle, artists) {
        const words = normalizeText(title).split(" ").filter(Boolean);
        const allowed = new Set();
        const add = function (word) {
            if (!word) return;
            allowed.add(word);
            allowed.add(stemWord(word));
        };
        for (const word of targetTitle.split(" ")) add(word);
        for (const artist of artists || []) {
            for (const word of normalizeText(artist).split(" ")) add(word);
        }

        const targetIsArabic = /[\u0600-\u06FF]/.test(targetTitle);
        return words.filter(function (word) {
            if (word.length < 3) return false;
            // Ignore the other script: bilingual titles are translations.
            if (/[\u0600-\u06FF]/.test(word) !== targetIsArabic) return false;
            if (allowed.has(word) || allowed.has(stemWord(word))) return false;
            if (DECORATION_WORDS.has(word) || DECORATION_WORDS.has(stemWord(word))) return false;
            if (THEME_FILLER_WORDS.has(word) || THEME_FILLER_WORDS.has(stemWord(word))) return false;
            return true;
        });
    }

    // Altered/reuploaded versions. These must never be auto-picked when the
    // Spotify track is the normal song, but stay allowed when its title asks
    // for that version (e.g. "Song (Remix)").
    const WRONG_VERSION_MARKERS = [
        "slowed", "reverb", "nightcore", "sped up", "speed up", "8d",
        "bass boosted", "karaoke", "instrumental", "cover", "remix",
        "bootleg", "mashup", "medley", "ringtone", "reaction", "tutorial",
        "piano", "guitar", "violin", "remake",
    ];

    function isWrongVersionTitle(title, targetTitle) {
        const raw = String(title || "").toLowerCase();
        const target = normalizeText(targetTitle);
        for (const marker of WRONG_VERSION_MARKERS) {
            const norm = normalizeText(marker);
            if (!norm || target.includes(norm)) continue;
            // Check the raw title: normalizeText drops whole bracketed groups
            // such as "(Official Reaction)", which would hide the marker.
            const re = new RegExp(
                "(?:^|[^a-z0-9])" + norm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?:[^a-z0-9]|$)"
            );
            if (re.test(raw)) return true;
        }
        return false;
    }

    const THEME_CONTEXT_WORDS = new Set(
        ["شاره", "بدايه", "مقدمه", "اغنيه", "opening", "intro", "theme", "soundtrack", "ost"]
            .map(function (w) { return normalizeText(w); })
    );

    function hasThemeContext(title) {
        const words = normalizeText(title).split(" ").filter(Boolean);
        for (const word of words) {
            if (THEME_CONTEXT_WORDS.has(word)) return true;
            const stem = stemWord(word);
            for (const marker of THEME_CONTEXT_WORDS) {
                if (stemWord(marker) === stem) return true;
            }
        }
        return false;
    }

    // Official/Topic/verified channels carry the real audio; fan reuploads
    // often add an intro or replace the vocal. Tiebreak only, never a filter.
    function isOfficialThemeChannel(candidate, track) {
        const channel = normalizeText(candidate.channel || candidate.uploader || "");
        if (!channel) return false;
        if (/(?:^|\s)topic$/.test(channel)) return true;
        if (candidate.verified) return true;
        const compact = channel.replace(/\s+/g, "");
        return (track.artists || []).map(normalizeText).some(function (artist) {
            return artist && artist.replace(/\s+/g, "") === compact;
        });
    }

    // The official Spacetoon upload is the reference audio for a Spacetoon
    // song; fan channels ("Spacetoon Legend", "أغاني سبيس تون", singer
    // channels) are not interchangeable with it.
    const SPACETOON_CHANNELS = new Set(
        ["spacetoon", "سبيستون", "spacetoon tv", "spacetoon channel", "قناه سبيستون"]
            .map(normalizeText)
    );

    function isSpacetoonChannel(candidate) {
        const channel = normalizeText(candidate.channel || candidate.uploader || "");
        if (!channel) return false;
        if (SPACETOON_CHANNELS.has(channel)) return true;
        // Dual-named channels such as "Spacetoon - سبيستون".
        const parts = channel.split(/[-|]/).map(function (part) { return part.trim(); })
            .filter(Boolean);
        return parts.length === 2 && parts.every(function (part) {
            return SPACETOON_CHANNELS.has(part);
        });
    }

    // Tarek Tourgane performs most (not all) of the Spacetoon themes and owns
    // the artist channels for them. Used only to recognise official uploads..
    function isTarekChannel(candidate) {
        const channel = normalizeText(candidate.channel || candidate.uploader || "");
        return Boolean(channel) && /tarek tourgane|طارق العربي طرقان/.test(channel);
    }

    // A sequel/instalment upload ("Part 3", "Season 2", "new") is a different
    // song from the base theme even when the show name matches.
    function hasMismatchedVersion(candidate, targetTitle) {
        const cand = normalizeText(candidate.title);
        const target = normalizeText(targetTitle);
        if (/الجز/.test(cand) && !/الجز/.test(target)) return true;
        const stems = function (text) {
            return new Set(
                normalizeText(text)
                    .split(" ")
                    .filter(Boolean)
                    .map(stemWord)
            );
        };
        const candStems = stems(candidate.title);
        const targetStems = stems(targetTitle);
        return SEQUEL_MARKERS.some(function (marker) {
            const stem = stemWord(normalizeText(marker));
            return stem && candStems.has(stem) && !targetStems.has(stem);
        });
    }

    // Show names often lead with a generic word ("مغامرات سوسان",
    // "حكايات فرحان"). Those words alone cannot identify the song, so drop
    // them before comparing; every remaining word must appear in the title.
    const THEME_TITLE_PREFIXES = new Set([
        "مغامرات",
        "ابطال",
        "حكايات",
        "عالم",
        "رحله",
        "جزيره",
        "مدينه",
    ]);

    function sharesThemeHeadline(candidate, targetTitle) {
        const targetWords = normalizeText(targetTitle).split(" ").filter(Boolean);
        const core = targetWords.filter(function (word) {
            return word.length >= 3 && !THEME_TITLE_PREFIXES.has(word);
        });
        if (!core.length) return false;
        const candWords = new Set(
            normalizeText(candidate.title).split(" ").filter(Boolean).map(stemWord)
        );
        return core.every(function (word) {
            return candWords.has(stemWord(word));
        });
    }

    function isOfficialThemeArtist(candidate) {
        return isSpacetoonChannel(candidate) || isTarekChannel(candidate);
    }

    // A concert taping ("كوميك كون دبي", "حفلة ...") is not the studio theme,
    // and a short cut is not the full song. Everything else competes by views.
    const THEME_EVENT_MARKERS = [
        "كوميك كون",
        "comic con",
        "حفله",
        "حفلة",
        "مهرجان",
        "festival",
        "concert",
        "live at",
        "live from",
    ];

    function isThemeEventUpload(candidate, targetTitle) {
        const title = normalizeText(candidate.title);
        const target = normalizeText(targetTitle);
        return THEME_EVENT_MARKERS.some(function (marker) {
            const norm = normalizeText(marker);
            return norm && title.includes(norm) && !target.includes(norm);
        });
    }

    // Among the official uploads of a theme, take the one with the most views
    // that is a full studio-length upload; a near-length version breaks ties.
    function pickThemeUpload(list, targetTitle, track) {
        const target = track.durationSec ? Math.round(track.durationSec) : 0;
        let best = null;
        let bestKey = null;
        for (const candidate of list || []) {
            const offSong =
                isThemeEventUpload(candidate, targetTitle) ||
                (target > 0 && candidate.duration > 0 && candidate.duration < target * 0.8);
            const versionExtra =
                PART_MARKER_RE.test(normalizeText(targetTitle)) &&
                hasMismatchedVersion(candidate, targetTitle)
                    ? 1
                    : 0;
            const delta = target > 0 && candidate.duration > 0
                ? Math.abs(candidate.duration - target)
                : 999;
            // Only an explicit part/season in the Spotify name makes the version
            // decisive. Otherwise views choose among official uploads.
            const key = [offSong ? 1 : 0, versionExtra, -(Number(candidate.views) || 0), delta];
            if (!bestKey ||
                key[0] < bestKey[0] ||
                (key[0] === bestKey[0] &&
                    (key[1] < bestKey[1] ||
                        (key[1] === bestKey[1] &&
                            (key[2] < bestKey[2] ||
                                (key[2] === bestKey[2] && key[3] < bestKey[3])))))) {
                best = candidate;
                bestKey = key;
            }
        }
        return best;
    }

    // Music-catalog uploads mirror YouTube's song badge. Keep only candidates
    // that look like the actual song, then prefer the official Spacetoon channel
    // and otherwise the most viewed upload. Duration only breaks a view tie.
    function pickMusicSong(list, targetTitle, track) {
        const target = Number(track.durationSec) || 0;
        let best = null;
        let bestKey = null;
        for (const candidate of list || []) {
            if (candidate._titleMatched === false) continue;
            if ((Number(candidate.score) || 0) <= 0) continue;
            const official = isSpacetoonChannel(candidate) ? 1 : 0;
            const delta = target > 0 && candidate.duration > 0
                ? Math.abs(candidate.duration - target)
                : 999;
            const key = [-official, -(Number(candidate.views) || 0), delta];
            const better = !bestKey ||
                key[0] < bestKey[0] ||
                (key[0] === bestKey[0] &&
                    (key[1] < bestKey[1] || (key[1] === bestKey[1] && key[2] < bestKey[2])));
            if (better) {
                best = candidate;
                bestKey = key;
            }
        }
        return best;
    }

    // Among equally valid uploads, the one with the most views is the version
    // people actually listen to (and the one YouTube itself ranks highest).
    function pickMostViewed(list) {
        let best = null;
        for (const candidate of list || []) {
            if (!best) {
                best = candidate;
                continue;
            }
            const views = Number(candidate.views) || 0;
            const bestViews = Number(best.views) || 0;
            const score = Number(candidate.score) || 0;
            const bestScore = Number(best.score) || 0;
            if (views > bestViews || (views === bestViews && score > bestScore)) {
                best = candidate;
            }
        }
        return best;
    }

    function durationNearTarget(candidate, track, slackSec) {
        const target = Number(track.durationSec) || 0;
        if (!(target > 0) || !(candidate.duration > 0)) return true;
        return Math.abs(candidate.duration - target) <= Math.max(slackSec, target * 0.4);
    }

    // Artist-run channels and Topic channels are the authoritative upload for
    // a normal song. Verified channels are a weaker signal; lyrics/fan
    // reuploads have neither.
    function isArtistChannel(candidate, track) {
        const channel = normalizeText(candidate.channel || candidate.uploader || "");
        if (!channel) return false;
        const topic = /^(.*?)\s*-\s*topic$/.exec(channel);
        const base = (topic ? topic[1] : channel).replace(/\s+/g, "");
        if (!base) return false;
        const artists = (track.artists || []).map(normalizeText).filter(Boolean);
        if (artists.some(function (artist) { return artist.replace(/\s+/g, "") === base; })) return true;
        return Boolean(candidate.verified) && artists.some(function (artist) {
            return artist && channel.includes(artist);
        });
    }

    function candidateAuthority(candidate, track) {
        return isArtistChannel(candidate, track) ? 2 : 0;
    }

    // A non-live Spotify track should not resolve to a concert/theatre upload
    // just because it has more views. Tracks that ask for a live version are
    // handled by the caller and stay allowed.
    function isLiveVersionTitle(title) {
        const raw = String(title || "").toLowerCase();
        if (/(?:^|[^a-z])(?:live|concert)(?:[^a-z]|$)/.test(raw)) return true;
        return /(?:^|[\s\-\[\(])(?:حفلة|حفله|لايف|مسرح)(?:[\s\]\)\-]|$)/.test(raw);
    }

    function targetAsksForLive(name) {
        const raw = String(name || "").toLowerCase();
        return /(?:^|[^a-z])(?:live|concert)(?:[^a-z]|$)/.test(raw) ||
            /حفلة|حفله|لايف|مسرح/.test(raw);
    }

    // Normal songs: the artist's own channel/Topic upload wins when it exists
    // ("first artist"); otherwise take the most-viewed valid match from the
    // search list. A barely-viewed clone must not beat the popular upload.
    function pickAuthoritativeSong(entries, track) {
        const list = (entries || []).map(function (entry) { return entry.candidate; });
        const targetTitle = normalizeText(cleanTitle(track.name));
        const owned = list.filter(function (candidate) {
            return candidateAuthority(candidate, track) > 0 &&
                channelLooksReal(candidate) &&
                titleMatchesTarget(candidate.title, targetTitle);
        });
        const pool = owned.length ? owned : list;
        // Among equally valid artist uploads, the one YouTube lists as music (♪)
        // is the real song rather than a fan reupload.
        const music = pool.filter(function (candidate) {
            return candidate.music && titleMatchesTarget(candidate.title, targetTitle);
        });
        return pickMostViewed(music.length ? music : pool);
    }

    function pickFirstListSong(candidates, track, preferArtist) {
        const targetTitle = normalizeText(cleanTitle(track.name));
        if (PART_MARKER_RE.test(targetTitle)) return null;
        const normArtists = (track.artists || []).map(normalizeText).filter(Boolean);

        let first = null;
        let firstKey = null;
        let firstClean = null;
        let firstCleanKey = null;
        const cleans = [];
        const normals = [];
        const passed = [];
        // Providers each number their own list from zero, so two real uploads
        // can share the same rank. Break that tie by views (then score)
        // instead of letting provider merge order decide.
        const betterThan = function (candidate, key, best, bestKey) {
            if (!bestKey) return true;
            if (key[0] !== bestKey[0]) return key[0] < bestKey[0];
            if (key[1] !== bestKey[1]) return key[1] < bestKey[1];
            const views = Number(candidate.views) || 0;
            const bestViews = Number(best.views) || 0;
            if (views !== bestViews) return views > bestViews;
            return (Number(candidate.score) || 0) > (Number(best.score) || 0);
        };
        for (let i = 0; i < candidates.length; i++) {
            const candidate = candidates[i];
            if (candidate._titleMatched === false) continue;
            if (!(candidate.duration >= 45 && candidate.duration <= 600)) continue;
            // A 75-second theme is not the same song as a 186-second track
            // that happens to share its name. Keep theme uploads near length.
            if (!preferArtist && !durationNearTarget(candidate, track, 30)) continue;
            if (!preferArtist && isThemeCoverUpload(candidate)) continue;
            const titleNorm = normalizeText(candidate.title);
            const channelNorm = normalizeText(candidate.channel || candidate.uploader || "");
            const extras = preferArtist
                ? []
                : extraThemeTitleWords(candidate.title, targetTitle, track.artists);
            // The artist must lead the title or the channel: "Amon - Let It
            // Go" matches, but "Let It Go by Morissette Amon" is another artist.
            const artistLeads = function (text) {
                return normArtists.some(function (artist) {
                    return text === artist || text.startsWith(artist + " ");
                });
            };
            const artistMatched = preferArtist &&
                (artistLeads(titleNorm) || artistLeads(channelNorm));
            // A normal song must name its artist and its title: that keeps a
            // same-titled song by someone else out of the pick.
            if (preferArtist) {
                if (!artistMatched) continue;
            } else if (!isSongUpload(candidate) && !titleMatchesTarget(titleNorm, targetTitle)) {
                const officialAlias =
                    isThemeTrack(track) &&
                    isOfficialThemeArtist(candidate) &&
                    sharesThemeHeadline(candidate, targetTitle);
                if (!officialAlias) continue;
            }
            if (preferArtist && !targetAsksForLive(track.name) && isLiveVersionTitle(candidate.title)) {
                continue;
            }
            if (isClipUpload(candidate, targetTitle)) continue;
            if (isWrongVersionTitle(candidate.title, targetTitle)) continue;
            passed.push(candidate);
            // A normal song is found through "artist + title", so that list is
            // authoritative. A Spacetoon theme is found through the bare show
            // name, but only near the top: deeper results are unrelated.
            const bare = Number(candidate.bareRank);
            const artist = Number(candidate.artistRank);
            const primary = preferArtist
                ? artist
                : (Number.isFinite(bare) && bare <= 5 ? bare : undefined);
            const secondary = preferArtist ? bare : artist;
            let key;
            if (Number.isFinite(primary)) key = [0, primary];
            else if (Number.isFinite(secondary)) key = [1, secondary];
            else key = [2, Number.isFinite(Number(candidate.rank)) ? Number(candidate.rank) : i];
            if (betterThan(candidate, key, first, firstKey)) {
                firstKey = key;
                first = candidate;
            }
            if (preferArtist) {
                normals.push({ candidate: candidate, key: key });
            }
            // A base theme may be uploaded with an instalment suffix, but a
            // title that names a different song/show must not be trusted just
            // because YouTube ranked it first.
            if (!preferArtist && extras.length === 0) {
                cleans.push({ candidate: candidate, key: key });
                if (betterThan(candidate, key, firstClean, firstCleanKey)) {
                    firstCleanKey = key;
                    firstClean = candidate;
                }
            }
        }

        // Start from the best-ranked candidate. A cleaner title can break the
        // tie, but only inside the same small window: a 488-view "2022" clip
        // must not beat the real upload just because it says "أغنية".
        let selected = first;
        let selectedKey = firstKey;
        if (!preferArtist && firstClean && firstKey &&
            firstCleanKey[0] === firstKey[0] &&
            firstCleanKey[1] <= firstKey[1] + 2) {
            selected = firstClean;
            selectedKey = firstCleanKey;
        }
        if (preferArtist && normals.length) {
            selected = pickAuthoritativeSong(normals, track) || selected;
        }
        if (!preferArtist && selected && cleans.length && !isOfficialThemeChannel(selected, track)) {
            cleans.sort(function (a, b) { return a.key[0] - b.key[0] || a.key[1] - b.key[1]; });
            // A title that says "شارة"/"opening" is the actual theme; a bare
            // show name may be a clip. Stay inside the same top window.
            const contextPick = cleans.find(function (entry) {
                return selectedKey &&
                    entry.key[0] === selectedKey[0] &&
                    entry.key[1] <= selectedKey[1] + 2 &&
                    hasThemeContext(entry.candidate.title) &&
                    durationNearTarget(entry.candidate, track, 30);
            });
            if (contextPick) {
                selected = contextPick.candidate;
                selectedKey = contextPick.key;
            }
            // A clean official upload of exactly this song, near the Spotify
            // length, beats a fan reupload even when it ranks a little lower.
            if (!isOfficialThemeChannel(selected, track)) {
                const official = cleans.find(function (entry) {
                    return isOfficialThemeChannel(entry.candidate, track) &&
                        normalizeText(entry.candidate.title) === targetTitle &&
                        durationNearTarget(entry.candidate, track, 15);
                });
                if (official) selected = official.candidate;
            }
        }
        // Spacetoon songs live on the Spacetoon channel, and most of their
        // themes are performed by Tarek Tourgane. Preference order: official
        // Spacetoon channel, then his artist channels, then best match.
        if (!preferArtist && passed.length) {
            const onSong = passed.filter(function (candidate) {
                return durationNearTarget(candidate, track, 25) &&
                    (titleMatchesTarget(candidate.title, targetTitle) ||
                        (isOfficialThemeArtist(candidate) && sharesThemeHeadline(candidate, targetTitle))) &&
                    // The closing theme shares the show name but is a different song.
                    !hasMismatchedEdition(candidate.title, targetTitle) &&
                    // A part/season label disqualifies a fan upload, but the
                    // official Spacetoon channel is still the reference for the
                    // show; it is ranked below an exact version, not dropped.
                    (!hasMismatchedVersion(candidate, targetTitle) || isSpacetoonChannel(candidate));
            });
            // Official Spacetoon channel first, then the most-watched valid
            // song. A scene/recap upload that merely names the show must never
            // win.
            const songish = onSong.filter(function (candidate) {
                return isThemeSongUpload(candidate, targetTitle);
            });
            const pool = songish.length ? songish : onSong;
            const spacPick = pickThemeUpload(pool.filter(isSpacetoonChannel), targetTitle, track);
            // Music-badged uploads can carry bare titles, so look at the full
            // song pool rather than only the theme-word subset.
            const musicPool = onSong.filter(function (candidate) { return candidate.music; });
            selected = spacPick || pickMusicSong(musicPool, targetTitle, track) || pickMostViewed(pool) || selected;
        }
        return selected;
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
        const uploaderLower = String(candidate.uploader || candidate.channel || "").toLowerCase();

        let score = Math.max(0, 20 - rankIdx) * 1.4;

        // 1. Track title similarity (whole words, not substrings)
        let titleMatched = true;
        const candStems = new Set(candTitleNorm.split(" ").filter(Boolean).map(stemWord));
        const trackTitleCompact = compactText(trackTitleNorm);
        if (trackTitleNorm && (candTitleNorm.includes(trackTitleNorm) ||
            titleMatchesTarget(candTitleNorm, trackTitleNorm) ||
            (trackTitleCompact.length >= 4 && compactText(candTitleNorm).includes(trackTitleCompact)))) {
            score += 32;
        } else {
            const titleTokens = tokenize(trackTitleClean);
            const strongTokens = titleTokens.filter(function (t) { return t.length >= 3; });
            const tokens = strongTokens.length ? strongTokens : titleTokens;
            if (tokens.length > 0) {
                let hits = 0;
                for (const tok of tokens) {
                    const re = new RegExp("(?:^|\\s)" + tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?:\\s|$)");
                    if (re.test(candTitleNorm) || candStems.has(stemWord(tok))) hits++;
                }
                const ratio = hits / tokens.length;
                if (hits === 0) { score -= 200; titleMatched = false; }
                else if (ratio < 0.6) { score -= 100; titleMatched = false; }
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
        if (candidate.music) score += 12;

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

        // 6. Reject scenes, montages, other instalments, and added song words.
        for (const clip of CLIP_MARKERS) {
            const marker = normalizeText(clip);
            if (marker && !trackTitleNorm.includes(marker) &&
                (candTitleNorm.includes(marker) || candUploaderNorm.includes(marker))) {
                score -= 130;
            }
        }

        const candWordList = candTitleNorm.split(" ").filter(Boolean);
        const candWords = new Set(candWordList);
        const targetWords = new Set(trackTitleNorm.split(" ").filter(Boolean));

        for (const sequel of SEQUEL_MARKERS) {
            if (candWords.has(sequel) && !targetWords.has(sequel)) score -= 70;
        }
        if (/الجز/.test(candTitleNorm) && !/الجز/.test(trackTitleNorm)) score -= 150;
        // The closing theme is a different song from the opening.
        if (hasMismatchedEdition(candidate.title, trackTitleNorm)) {
            score -= 220;
            titleMatched = false;
        }

        for (const song of SONG_MARKERS) {
            const marker = normalizeText(song);
            if (marker && (candTitleNorm.includes(marker) || candUploaderNorm.includes(marker))) {
                score += 25;
                break;
            }
        }

        if (titleMatched) {
            const allowed = new Set();
            const addAllowed = function (w) {
                if (!w) return;
                allowed.add(w);
                allowed.add(stemWord(w));
            };
            for (const w of targetWords) addAllowed(w);
            for (const a of (track.artists || [])) {
                for (const w of normalizeText(a).split(" ")) addAllowed(w);
            }
            for (const w of candUploaderNorm.split(" ")) addAllowed(w);
            const targetIsArabic = /[\u0600-\u06FF]/.test(trackTitleNorm);
            const extras = candWordList.filter(function (w) {
                if (w.length < 3) return false;
                const isArabicWord = /[\u0600-\u06FF]/.test(w);
                if (isArabicWord !== targetIsArabic) return false;
                return !allowed.has(w) && !allowed.has(stemWord(w)) &&
                    !DECORATION_WORDS.has(w) && !DECORATION_WORDS.has(stemWord(w));
            });
            if (extras.length) score -= Math.min(300, extras.length * 80);
        }

        // 7. Duration closeness (allows music video intro/outro skits within ~45s)
        if (track.durationSec > 0 && candidate.duration > 0) {
            const diff = Math.abs(candidate.duration - track.durationSec);
            if (diff <= 3) score += 60;
            else if (diff <= 8) score += 45;
            else if (diff <= 15) score += 25;
            else if (diff <= 45) score += 8;
            else if (diff > 120) score -= 60;
        }

        // An official Spacetoon/Tarek upload named just with the song ("سوسان")
        // still belongs to the show theme ("مغامرات سوسان"). Accept it when
        // the channel is authoritative and the headline word is present.
        if (!titleMatched &&
            !hasMismatchedEdition(candidate.title, trackTitleNorm) &&
            isThemeTrack(track) &&
            isOfficialThemeArtist(candidate) &&
            sharesThemeHeadline(candidate, trackTitleNorm)) {
            titleMatched = true;
            score += 40;
        }

        // Remember whether the title actually names this song. The list picker
        // uses it so a different song by the same artist cannot slip through.
        candidate._titleMatched = titleMatched;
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
            const rank = Number.isFinite(Number(candidates[i].rank)) ? Number(candidates[i].rank) : i;
            const s = scoreCandidate(candidates[i], track, rank, maxBatchViews);
            candidates[i].score = s;
            if (s > bestScore) {
                bestScore = s;
                best = candidates[i];
            }
        }

        // For a base theme, use the first song in the search list, including
        // instalment uploads. No view counting.
        const firstSong = pickFirstListSong(candidates, track, !isThemeTrack(track));
        if (firstSong) return firstSong;
        // A part-specific theme is not handled by pickFirstListSong; the most
        // watched official channel upload is still the reference version.
        if (isThemeTrack(track)) {
            let official = null;
            for (const candidate of candidates) {
                if (!candidate.catalog) continue;
                if (!official || (Number(candidate.views) || 0) > (Number(official.views) || 0)) {
                    official = candidate;
                }
            }
            if (official) return official;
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

    // Providers are searched in tiers, fastest first. The Piped mirrors answer
    // in ~0.4 s while the Invidious fallbacks sit on distant hosts that are
    // often rate-limited, so they are only asked when the fast tier returned
    // nothing at all. A failing host rests: a fast mirror only briefly, a
    // timed-out host for longer.
    const PROVIDER_REST_MS = 5 * 60 * 1000;
    const PROVIDER_REST_SHORT_MS = 60 * 1000;
    const providerRest = new Map();

    async function searchTier(providers, query, filter) {
        const active = providers.filter(function (provider) {
            return (providerRest.get(provider.name) || 0) <= Date.now();
        });
        if (!active.length) return [];
        const results = await Promise.all(active.map(function (provider) {
            return fetchFromProvider(provider, query, filter);
        }));
        const merged = [];
        const seen = new Set();
        results.forEach(function (result, index) {
            if (!result || result.status !== "ok") {
                if (!result || result.status === "error") {
                    const provider = active[index];
                    const rest = provider.type === "piped" ? PROVIDER_REST_SHORT_MS : PROVIDER_REST_MS;
                    providerRest.set(provider.name, Date.now() + rest);
                }
                return;
            }
            providerRest.delete(active[index].name);
            for (const candidate of result.candidates) {
                if (seen.has(candidate.videoId)) continue;
                seen.add(candidate.videoId);
                merged.push(candidate);
            }
        });
        return merged;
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
            const byId = new Map();
            const bareQueries = new Set(bareTitleQueries(track));
            const mergeCandidates = function (candidates, isBare) {
                for (const candidate of candidates) {
                    const prev = byId.get(candidate.videoId);
                    if (!prev) {
                        const entry = Object.assign({}, candidate);
                        if (Number.isFinite(candidate.rank)) {
                            entry[isBare ? "bareRank" : "artistRank"] = candidate.rank;
                        }
                        byId.set(candidate.videoId, entry);
                        continue;
                    }
                    if (Number.isFinite(candidate.rank)) {
                        if (!Number.isFinite(prev.rank) || candidate.rank < prev.rank) {
                            prev.rank = candidate.rank;
                        }
                        const key = isBare ? "bareRank" : "artistRank";
                        if (!Number.isFinite(prev[key]) || candidate.rank < prev[key]) {
                            prev[key] = candidate.rank;
                        }
                    }
                }
            };
            const collect = async function (providers) {
                for (const query of queries) {
                    const isBare = bareQueries.has(query);
                    mergeCandidates(await searchTier(providers, query), isBare);
                }
            };
            // Piped answers first. Invidious is only asked when Piped answered
            // nothing at all: its hosts come and go, so consulting it while
            // Piped already answered would make the same track resolve
            // differently from one run to the next (Play Unavailable and
            // Download Song follow the same rule, so all three agree).
            const pipedProviders = PROVIDERS.filter(function (provider) { return provider.type === "piped"; });
            const pipedActive = pipedProviders.some(function (provider) {
                return (providerRest.get(provider.name) || 0) <= Date.now();
            });
            await collect(pipedProviders);
            if (pipedActive && byId.size === 0) {
                await collect(PROVIDERS.filter(function (provider) { return provider.type === "invidious"; }));
            }
            // Music catalog searches mirror YouTube's song badge. They use the
            // same Piped mirrors with their own rest keys so a music failure
            // cannot disable normal search.
            const mergeMusic = function (candidates) {
                for (const candidate of candidates) {
                    const prev = byId.get(candidate.videoId);
                    if (!prev) {
                        byId.set(candidate.videoId, Object.assign({}, candidate, { musicRank: candidate.rank }));
                        continue;
                    }
                    prev.music = true;
                    if (!Number.isFinite(prev.musicRank) || candidate.rank < prev.musicRank) {
                        prev.musicRank = candidate.rank;
                    }
                }
            };
            if (pipedActive) {
                const musicProviders = pipedProviders.map(function (provider) {
                    return { name: provider.name + ":music", base: provider.base, type: provider.type };
                });
                const musicJobs = [];
                for (const query of queries) {
                    for (const filter of ["music_videos", "music_songs"]) {
                        musicJobs.push(searchTier(musicProviders, query, filter));
                    }
                }
                const settled = await Promise.allSettled(musicJobs);
                settled.forEach(function (result) {
                    if (result.status === "fulfilled") mergeMusic(result.value);
                });
            }
            await mergeThemeCatalogCandidates(byId, track);
            const list = Array.from(byId.values());
            await attachChannelSubs(list, track);
            const eligible = isThemeTrack(track)
                ? list.filter(function (candidate) { return !isThemeCoverUpload(candidate); })
                : list;
            const match = pickBestVideo(eligible, track);
            if (match) {
                const watchUrl = youtubeWatchUrl(match.videoId);
                if (id) setCachedUrl(id, watchUrl);
                return watchUrl;
            }
            // No confident match: fall back to a YouTube search for the track.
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

    async function searchInYouTube(uris) {
        const selected = uris.slice(0, MAX_TRACKS);
        const urls = [];
        for (const uri of selected) {
            try {
                const track = await readTrack(uri);
                if (!track) continue;
                const queries = buildQueries(track);
                if (queries.length === 0) continue;
                // Themes are searched by their bare name; normal songs by
                // artist + title, so the results are the ones people expect.
                const query = isThemeTrack(track) ? queries[queries.length - 1] : queries[0];
                urls.push(youtubeSearchUrl(query));
            } catch (error) {
                console.error("[open-in-youtube] search failed for " + uri, error);
            }
        }
        if (urls.length === 0) {
            Spicetify.showNotification("Could not read the selected track", true);
            return;
        }
        for (const url of urls) {
            window.open(url);
        }
        if (uris.length > MAX_TRACKS) {
            Spicetify.showNotification("Opened " + MAX_TRACKS + " of " + uris.length + " searches");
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

    const SEARCH_ICON =
        '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">' +
        '<path d="M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"/>' +
        "</svg>";

    try {
        new Spicetify.ContextMenu.Item(
            "Open in YouTube",
            openInYouTube,
            onlyTracks,
            YT_ICON
        ).register();

        new Spicetify.ContextMenu.Item(
            "Search in YouTube",
            searchInYouTube,
            onlyTracks,
            SEARCH_ICON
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
