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
        { name: "invidious-chocolatemoo", type: "invidious", base: "https://yt.chocolatemoo53.com" },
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
                verified: Boolean(item.uploaderVerified || item.authorVerified),
                duration: Number(item.duration || item.lengthSeconds || 0),
                views: Number(item.views || item.viewCount || 0),
                isShort: Boolean(item.isShort),
                rank: out.length,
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

    // "الجزء"/"الموسم" variants are different songs. For a base theme, use the
    // first song in the search list, in YouTube order. This includes instalment
    // uploads: whatever the list shows first is the version people mean. A
    // specific instalment track keeps the normal scoring so that part wins.
    const PART_MARKER_RE = /الجز|الموسم|موسم|season|part/i;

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
        "piano", "guitar", "violin",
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

    // Normal songs are chosen by popularity: people want the upload others
    // actually listen to, not a barely-viewed clone. An artist/Topic channel
    // only gets a small edge when two uploads are similarly popular.
    function pickAuthoritativeSong(entries, track) {
        let best = null;
        let bestPopularity = -Infinity;
        let bestAuthority = -1;
        let bestScore = -Infinity;
        let bestKey = null;
        for (const entry of entries) {
            const candidate = entry.candidate;
            const authority = candidateAuthority(candidate, track);
            const views = Math.max(0, Number(candidate.views) || 0);
            const popularity =
                (views > 0 ? Math.log10(views + 1) : 0) + authority * 0.03;
            const score = Number.isFinite(Number(candidate.score))
                ? Number(candidate.score)
                : 0;
            const better =
                popularity > bestPopularity ||
                (popularity === bestPopularity &&
                    (authority > bestAuthority ||
                        (authority === bestAuthority &&
                            (score > bestScore ||
                                (score === bestScore &&
                                    (!bestKey ||
                                        entry.key[0] < bestKey[0] ||
                                        (entry.key[0] === bestKey[0] && entry.key[1] < bestKey[1])))))));
            if (!best || better) {
                best = candidate;
                bestPopularity = popularity;
                bestAuthority = authority;
                bestScore = score;
                bestKey = entry.key;
            }
        }
        return best;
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
                continue;
            }
            if (preferArtist && !targetAsksForLive(track.name) && isLiveVersionTitle(candidate.title)) {
                continue;
            }
            if (isClipUpload(candidate, targetTitle)) continue;
            if (isWrongVersionTitle(candidate.title, targetTitle)) continue;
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
        const uploaderLower = candidate.uploader.toLowerCase();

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

    async function searchAllProviders(query) {
        const results = await Promise.all(PROVIDERS.map(function (provider) {
            return fetchFromProvider(provider, query);
        }));
        const merged = [];
        const seen = new Set();
        for (const result of results) {
            if (!result || result.status !== "ok") continue;
            for (const candidate of result.candidates) {
                if (seen.has(candidate.videoId)) continue;
                seen.add(candidate.videoId);
                merged.push(candidate);
            }
        }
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
            for (const query of queries) {
                const isBare = bareQueries.has(query);
                const candidates = await searchAllProviders(query);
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
            }
            const list = Array.from(byId.values());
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
