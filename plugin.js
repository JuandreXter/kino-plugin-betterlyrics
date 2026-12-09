const API_BASE = "https://api.betterlyrics.org";
const PRIMARY_TIMEOUT_MS = 4000;
const FALLBACK_TIMEOUT_MS = 3500;
const MAX_LINES = 800;
const MAX_LINE_CHARS = 300;
const MAX_PLAIN_CHARS = 20000;

export async function lyrics(query) {
  const song = normalizeQuery(query);
  if (!song.title && !song.artist) return null;

  const params = buildParams(song);
  const apiKey = readApiKey();
  const primary = await attempt("/getLyrics", params, apiKey, PRIMARY_TIMEOUT_MS);

  if (primary.status === 429) {
    fail("rate_limited", "Better Lyrics rate limit reached");
  }

  const primaryAnswer = answerFrom(primary, "Better Lyrics", "ttml", song);
  if (primaryAnswer) return primaryAnswer;

  const fallbacks = await Promise.all([
    attempt("/kugou/getLyrics", params, "", FALLBACK_TIMEOUT_MS),
    attempt("/qq/getLyrics", params, "", FALLBACK_TIMEOUT_MS),
  ]);

  const kugouAnswer = answerFrom(fallbacks[0], "Better Lyrics (Kugou)", "lrc", song);
  if (kugouAnswer) return kugouAnswer;

  const qqAnswer = answerFrom(fallbacks[1], "Better Lyrics (QQ)", "qrc", song);
  if (qqAnswer) return qqAnswer;

  const results = [primary, fallbacks[0], fallbacks[1]];
  if (results.some((result) => result.status === 429)) {
    fail("rate_limited", "Better Lyrics rate limit reached");
  }
  if (results.some(isTransient) && !results.some(hasDefinitiveAnswer)) {
    fail("unavailable", "Better Lyrics could not be reached");
  }
  return null;
}

function normalizeQuery(query) {
  const source = query && typeof query === "object" ? query : {};
  const ids = source.ids && typeof source.ids === "object" ? source.ids : {};
  const durationMs = Number(source.durationMs);
  return {
    title: text(source.title),
    artist: text(source.artist),
    album: text(source.album),
    durationMs: Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0,
    ids: {
      isrc: text(ids.isrc),
      musicbrainz: text(ids.musicbrainz),
      youtube: text(ids.youtube),
    },
  };
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function readApiKey() {
  try {
    const value = typeof kino !== "undefined" && kino && kino.config && typeof kino.config.get === "function"
      ? kino.config.get("apiKey")
      : "";
    return typeof value === "string" ? value.trim() : "";
  } catch {
    return "";
  }
}

function buildParams(song) {
  const seconds = song.durationMs > 0 ? Math.max(0, Math.round(song.durationMs / 1000)) : 0;
  const parts = [
    "s=" + encodeURIComponent(song.title),
    "a=" + encodeURIComponent(song.artist),
    "al=" + encodeURIComponent(song.album),
    "d=" + encodeURIComponent(String(seconds)),
  ];
  if (song.ids.youtube) parts.push("videoId=" + encodeURIComponent(song.ids.youtube));
  return parts.join("&");
}

async function attempt(path, params, apiKey, timeoutMs) {
  const headers = { Accept: "application/json" };
  if (apiKey) headers["X-API-Key"] = apiKey;
  const url = API_BASE + path + "?" + params;

  try {
    const response = await kino.fetch(url, { headers, timeoutMs });
    let body = null;
    try {
      body = JSON.parse(response.text());
    } catch {
      body = null;
    }
    return { status: response.status, ok: response.ok, body };
  } catch (error) {
    return {
      status: 0,
      ok: false,
      network: true,
      code: error && error.code ? String(error.code) : "network",
    };
  }
}

function isTransient(result) {
  return !result || result.network || result.status === 0 || result.status === 408 || result.status >= 500;
}

function hasDefinitiveAnswer(result) {
  return result && (result.status === 200 || result.status === 401 || result.status === 404 || result.status === 422);
}

function fail(code, message) {
  if (typeof kino !== "undefined" && kino && typeof kino.error === "function") {
    throw kino.error(code, message);
  }
  const error = new Error(message);
  error.code = code;
  throw error;
}

function answerFrom(result, label, format, song) {
  if (!result || !result.ok || !result.body || typeof result.body !== "object") return null;

  try {
    if (format === "ttml") {
      const xml = typeof result.body.ttml === "string"
        ? result.body.ttml
        : typeof result.body.lyrics === "string" && /<tt\b/i.test(result.body.lyrics)
          ? result.body.lyrics
          : "";
      if (!xml) return null;
      return makeAnswer(label, { lines: parseTTML(xml) });
    }

    if (typeof result.body.lyrics !== "string") return null;
    if (format === "qrc") {
      return makeAnswer(label, parseQRC(result.body.lyrics, song));
    }
    return makeAnswer(label, parseLRC(result.body.lyrics));
  } catch {
    return null;
  }
}

function makeAnswer(label, parsed) {
  let lines = normalizeLines(parsed && parsed.lines ? parsed.lines : []);
  if (lines.length > 0) {
    const answer = { synced: lines, label };
    while (lines.length > 1 && JSON.stringify(answer).length > 100000) {
      lines = lines.slice(0, Math.max(1, Math.floor(lines.length * 0.9)));
      answer.synced = lines;
    }
    return answer;
  }

  const plain = cleanPlain(parsed && parsed.plain ? parsed.plain : "");
  if (plain) return { plain, label };
  return null;
}

function parseTTML(xml) {
  const lines = [];
  const paragraph = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
  let match;

  while ((match = paragraph.exec(String(xml)))) {
    let ms = parseTime(getAttribute(match[1], "begin"));
    if (ms === null) {
      const firstSpan = /<span\b([^>]*)>/i.exec(match[2]);
      if (firstSpan) ms = parseTime(getAttribute(firstSpan[1], "begin"));
    }
    if (ms === null) continue;

    const value = cleanLine(extractTTMLText(match[2]));
    if (value) lines.push({ ms, text: value });
  }

  return lines;
}

function extractTTMLText(fragment) {
  let value = "";
  let skipTag = "";
  let skipDepth = 0;
  const token = /<!--[\s\S]*?-->|<![^>]*>|<\/?([A-Za-z_][\w:.-]*)([^>]*)>|[^<]+/g;
  let match;

  while ((match = token.exec(fragment))) {
    const raw = match[0];

    if (raw.startsWith("<!--") || raw.startsWith("<!")) continue;

    if (match[1]) {
      const tag = match[1].toLowerCase();
      const closing = raw.startsWith("</");
      const selfClosing = /\/>\s*$/.test(raw);

      if (skipTag) {
        if (tag === skipTag) {
          if (closing) skipDepth -= 1;
          else if (!selfClosing) skipDepth += 1;
          if (skipDepth <= 0) {
            skipTag = "";
            skipDepth = 0;
          }
        }
        continue;
      }

      if (!closing) {
        const role = getAttribute(match[2] || "", "ttm:role").toLowerCase();
        if (tag === "ttm:translation") {
          skipTag = tag;
          skipDepth = 1;
          continue;
        }
        if (tag === "span" && role === "x-bg" && !selfClosing) {
          skipTag = tag;
          skipDepth = 1;
          continue;
        }
        if (tag === "br") value += "\n";
      }
      continue;
    }

    if (!skipTag) value += decodeEntities(raw);
  }

  return value;
}

function parseLRC(source) {
  const lines = [];
  const plain = [];

  for (const rawLine of String(source).split(/\r?\n/)) {
    let rest = rawLine.trim();
    if (!rest) continue;
    if (/^\[(?:ti|ar|al|by|offset|re|ve):/i.test(rest)) continue;

    const times = [];
    let stamp;
    while ((stamp = /^\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/.exec(rest))) {
      const minutes = Number(stamp[1]);
      const seconds = Number(stamp[2]);
      const fraction = stamp[3] ? Number((stamp[3] + "00").slice(0, 3)) : 0;
      times.push(Math.round((minutes * 60 + seconds) * 1000 + fraction));
      rest = rest.slice(stamp[0].length);
    }

    if (times.length === 0) {
      const value = cleanLine(rest.replace(/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g, ""));
      if (value && !value.startsWith("[")) plain.push(value);
      continue;
    }

    const value = cleanLine(rest.replace(/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g, ""));
    if (!value) continue;
    for (const ms of times) lines.push({ ms, text: value });
  }

  return { lines, plain: plain.join("\n") };
}

function parseQRC(source, song) {
  let body = String(source);
  const content = /LyricContent\s*=\s*"([\s\S]*?)"\s*(?:\/?>|[A-Za-z_][\w:.-]*\s*=)/i.exec(body);
  if (content) body = content[1];
  body = decodeEntities(body).replace(/^\uFEFF/, "");

  const lines = [];
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim();
    const header = /^\[(\d+),(\d+)\]/.exec(line);
    if (!header) continue;

    const rest = line.slice(header[0].length);
    let value = "";
    let position = 0;
    let token;
    const timing = /\((\d+),(\d+)\)/g;

    while ((token = timing.exec(rest))) {
      value += rest.slice(position, token.index);
      position = token.index + token[0].length;
    }
    value += rest.slice(position);

    const ms = Number(header[1]);
    const cleaned = cleanLine(value);
    if (!cleaned || isCreditLine(cleaned)) continue;
    if (isOpeningMetadata(cleaned, song, ms)) continue;
    lines.push({ ms, text: cleaned });
  }

  return { lines };
}

const CREDIT_LINE = /^(?:lyrics|composed|arranged|producer|written|music|mixed|mastered|作词|作曲|编曲|制作人|出品|监制)\s*(?:by)?\s*[:：]/i;

function isCreditLine(value) {
  return CREDIT_LINE.test(value);
}

function isOpeningMetadata(value, song, ms) {
  if (ms > 30000) return false;

  const line = normalizeMetadata(value);
  const title = normalizeMetadata(song.title);
  const artist = normalizeMetadata(song.artist);
  if (!line) return true;
  if (title && line === title) return true;
  if (artist && line === artist) return true;
  if (title && artist) {
    if (line === title + " " + artist || line === artist + " " + title) return true;
  }
  return false;
}

function normalizeMetadata(value) {
  return text(value)
    .toLowerCase()
    .replace(/[^\w\u00c0-\u024f\u0400-\u04ff\u4e00-\u9fff]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function normalizeLines(source) {
  const seen = Object.create(null);
  const lines = [];

  for (const item of source) {
    const ms = Number(item && item.ms);
    if (!Number.isFinite(ms) || ms < 0) continue;
    const value = cleanLine(item && item.text);
    if (!value) continue;

    const rounded = Math.round(ms);
    const key = rounded + "\u0000" + value;
    if (seen[key]) continue;
    seen[key] = true;
    lines.push({ ms: rounded, text: value });
  }

  lines.sort((a, b) => a.ms - b.ms);
  return lines.slice(0, MAX_LINES);
}

function getAttribute(attributes, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp("(?:^|\\s)" + escaped + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)')", "i").exec(attributes);
  if (!match) return "";
  return match[1] !== undefined ? match[1] : match[2];
}

function parseTime(value) {
  const raw = text(value);
  if (!raw) return null;

  let match = /^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:[.,]\d+)?)$/.exec(raw);
  if (match) {
    const hours = match[1] ? Number(match[1]) : 0;
    const minutes = Number(match[2]);
    const seconds = Number(match[3].replace(",", "."));
    return Math.round((hours * 3600 + minutes * 60 + seconds) * 1000);
  }

  match = /^(\d+(?:[.,]\d+)?)(ms|s|m|h)$/i.exec(raw);
  if (match) {
    const amount = Number(match[1].replace(",", "."));
    const unit = match[2].toLowerCase();
    const factor = unit === "ms" ? 1 : unit === "s" ? 1000 : unit === "m" ? 60000 : 3600000;
    return Math.round(amount * factor);
  }

  match = /^(\d+(?:[.,]\d+)?)$/.exec(raw);
  if (match) return Math.round(Number(match[1].replace(",", ".")) * 1000);
  return null;
}

function cleanLine(value) {
  return scrub(decodeEntities(String(value || "")))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_LINE_CHARS);
}

function cleanPlain(value) {
  return scrub(decodeEntities(String(value || "")))
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, MAX_PLAIN_CHARS);
}

function scrub(value) {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, "")
    .replace(/[\u202A-\u202E\u2066-\u2069]/g, "");
}

function decodeEntities(value) {
  return String(value)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => fromCodePoint(hex, 16))
    .replace(/&#(\d+);/g, (_, decimal) => fromCodePoint(decimal, 10))
    .replace(/&quot;/gi, "\"")
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&");
}

function fromCodePoint(value, radix) {
  const code = parseInt(value, radix);
  if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return "";
  try {
    return String.fromCodePoint(code);
  } catch {
    return "";
  }
}
