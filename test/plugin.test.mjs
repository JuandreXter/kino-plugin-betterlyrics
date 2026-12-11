import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { lyrics } from "../plugin.js";

const manifest = JSON.parse(await readFile(new URL("../kino-plugin.json", import.meta.url), "utf8"));

const TTML = `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" itunes:timing="Word">
  <body dur="3:35.000">
    <div>
      <p begin="00:00:03.500" end="00:00:05.000">
        <span begin="00:00:03.500" end="00:00:04.000">Second</span>
        <span begin="00:00:04.000" end="00:00:04.500" ttm:role="x-bg"><span>echo</span></span> line
      </p>
      <p begin="00:00:01.250" end="00:00:02.000">
        <span begin="00:00:01.250" end="00:00:01.500">Hello</span> <span begin="00:00:01.500" end="00:00:02.000">world</span>
      </p>
      <p begin="2.75s" end="3.5s"><span>Offset &amp; decoded</span></p>
    </div>
  </body>
</tt>`;

const QRC = `<?xml version="1.0" encoding="utf-8"?>
<QrcInfos>
<QrcHeadInfo SaveTime="306" Version="100"/>
<LyricInfo LyricCount="1">
<Lyric_1 LyricType="1" LyricContent="[ti:Wanderlust]
[ar:The Weeknd]
[5767,324]Wanderlust - (5767,109)The (5876,106)Weeknd(5982,109)
[6091,2858]Lyrics (6091,125)by: (6216,117)Someone
[34059,2299]Is (34059,130)it (34189,120)so (34309,104)hard(34413,281)
"/>
</LyricInfo>
</QrcInfos>`;

const LRC = `[ti:Song]
[ar:Artist]
[offset:0]
[00:15.678][00:20.000]Twice <00:15.700>shown
[00:12.34]First line
[00:22.5]Last &amp; decoded
`;

function reply(status, body) {
  return { status, body };
}

function networkError(code = "network") {
  return { throws: code };
}

function response(status, body) {
  return {
    status,
    ok: status >= 200 && status < 300,
    text() {
      return typeof body === "string" ? body : JSON.stringify(body);
    },
  };
}

function installKino(routes, config = {}) {
  const calls = [];
  globalThis.kino = {
    config: {
      get(key) {
        return config[key];
      },
    },
    async fetch(url, options) {
      calls.push({ url, options });
      let route;
      if (url.includes("/kugou/getLyrics")) route = routes.kugou;
      else if (url.includes("/qq/getLyrics")) route = routes.qq;
      else route = routes.primary;
      if (!route) return response(404, { error: "not found" });

      if (route.throws) {
        const error = new Error(route.throws);
        error.code = route.throws;
        throw error;
      }
      return response(route.status, route.body);
    },
    error(code, message) {
      const error = new Error(message || code);
      error.code = code;
      return error;
    },
  };
  return calls;
}

test.afterEach(() => {
  delete globalThis.kino;
});

test("manifest declares the lyrics capability and the requested any-host permission", () => {
  assert.equal(manifest.apiVersion, 20);
  assert.deepEqual(manifest.capabilities, ["lyrics"]);
  assert.equal(manifest.entry, "plugin.js");
  assert.equal(manifest.fetchHosts, "any");
  assert.ok(manifest.hosts.includes("api.betterlyrics.org"));
});

test("word-synced TTML becomes ascending line-synced lyrics", async () => {
  installKino({ primary: reply(200, { ttml: TTML }) });

  const result = await lyrics({
    title: "Song",
    artist: "Artist",
    album: "Album",
    durationMs: 215000,
  });

  assert.equal(result.label, "Better Lyrics");
  assert.deepEqual(result.synced, [
    { ms: 1250, text: "Hello world", endMs: 2000, words: [ { ms: 1250, endMs: 1500, text: "Hello " }, { ms: 1500, endMs: 2000, text: "world " } ] },
    { ms: 2750, text: "Offset & decoded", endMs: 3500 },
    { ms: 3500, text: "Second line", endMs: 5000, words: [ { ms: 3500, endMs: 4000, text: "Second line " } ] },
  ]);
  assert.equal("words" in result.synced[0], true);
  assert.equal("plain" in result, false);
});

test("QQ QRC is the last fallback and word timings become line timings", async () => {
  installKino({
    primary: reply(404, { error: "no lyrics" }),
    kugou: reply(404, { error: "no lyrics" }),
    qq: reply(200, { lyrics: QRC, provider: "qq" }),
  });

  const result = await lyrics({
    title: "Wanderlust",
    artist: "The Weeknd",
    album: "Kiss Land",
    durationMs: 307000,
  });

  assert.equal(result.label, "Better Lyrics (QQ)");
  assert.deepEqual(result.synced, [{ ms: 34059, text: "Is it so hard" }]);
});

test("Kugou LRC wins over QQ when both fallbacks answer", async () => {
  installKino({
    primary: reply(404, { error: "no lyrics" }),
    kugou: reply(200, { lyrics: LRC, provider: "kugou" }),
    qq: reply(200, { lyrics: QRC, provider: "qq" }),
  });

  const result = await lyrics({
    title: "Song",
    artist: "Artist",
    album: "Album",
    durationMs: 215000,
  });

  assert.equal(result.label, "Better Lyrics (Kugou)");
  assert.deepEqual(result.synced, [
    { ms: 12340, text: "First line" },
    { ms: 15678, text: "Twice shown" },
    { ms: 20000, text: "Twice shown" },
    { ms: 22500, text: "Last & decoded" },
  ]);
});

test("builds the documented query and sends the API key only to the primary endpoint", async () => {
  const calls = installKino(
    {
      primary: reply(404, { error: "no lyrics" }),
      kugou: reply(404, { error: "no lyrics" }),
      qq: reply(404, { error: "no lyrics" }),
    },
    { apiKey: " secret-key " },
  );

  const result = await lyrics({
    title: "A Song",
    artist: "An Artist",
    album: "An Album",
    durationMs: 215900,
    ids: { youtube: "video123" },
  });

  assert.equal(result, null);
  const primary = new URL(calls[0].url);
  assert.equal(primary.origin + primary.pathname, "https://api.betterlyrics.org/getLyrics");
  assert.equal(primary.searchParams.get("s"), "A Song");
  assert.equal(primary.searchParams.get("a"), "An Artist");
  assert.equal(primary.searchParams.get("al"), "An Album");
  assert.equal(primary.searchParams.get("d"), "216");
  assert.equal(primary.searchParams.get("videoId"), "video123");
  assert.equal(calls[0].options.headers["X-API-Key"], "secret-key");
  assert.equal(calls[1].options.headers["X-API-Key"], undefined);
  assert.equal(calls[2].options.headers["X-API-Key"], undefined);
});

test("empty songs are ignored without a request", async () => {
  const calls = installKino({ primary: reply(200, { ttml: TTML }) });
  assert.equal(await lyrics({ title: "  ", artist: "" }), null);
  assert.equal(calls.length, 0);
});

test("no lyrics answers null instead of an error", async () => {
  installKino({
    primary: reply(401, { error: "API key required" }),
    kugou: reply(404, { error: "no lyrics" }),
    qq: reply(404, { error: "no lyrics" }),
  });

  assert.equal(await lyrics({ title: "Song", artist: "Artist" }), null);
});

test("a primary rate limit is reported as rate_limited", async () => {
  installKino({
    primary: reply(429, "Too Many Requests"),
    kugou: reply(404, { error: "no lyrics" }),
    qq: reply(404, { error: "no lyrics" }),
  });

  await assert.rejects(
    lyrics({ title: "Song", artist: "Artist" }),
    (error) => error.code === "rate_limited",
  );
});

test("a fallback rate limit is reported when no source answered", async () => {
  installKino({
    primary: reply(404, { error: "no lyrics" }),
    kugou: reply(429, "Too Many Requests"),
    qq: reply(404, { error: "no lyrics" }),
  });

  await assert.rejects(
    lyrics({ title: "Song", artist: "Artist" }),
    (error) => error.code === "rate_limited",
  );
});

test("network failures without a definitive answer are unavailable", async () => {
  installKino({
    primary: networkError("timeout"),
    kugou: networkError(),
    qq: networkError(),
  });

  await assert.rejects(
    lyrics({ title: "Song", artist: "Artist" }),
    (error) => error.code === "unavailable",
  );
});

test("a definitive no-lyrics fallback wins over a transient primary failure", async () => {
  installKino({
    primary: reply(500, { error: "upstream failed" }),
    kugou: reply(404, { error: "no lyrics" }),
    qq: reply(404, { error: "no lyrics" }),
  });

  assert.equal(await lyrics({ title: "Song", artist: "Artist" }), null);
});

test("bad lines are dropped and caps are enforced", async () => {
  const lines = Array.from({ length: 900 }, (_, index) => {
    const text = index === 0 ? "x".repeat(400) : `line ${index}`;
    return `<p begin="00:00:${String(index % 60).padStart(2, "0")}.000"><span>${text}</span></p>`;
  }).join("");
  const ttml = `<tt><body><div>${lines}</div></body></tt>`;
  installKino({ primary: reply(200, { ttml }) });

  const result = await lyrics({ title: "Song", artist: "Artist" });

  assert.equal(result.synced.length, 800);
  assert.equal(result.synced[0].text.length, 300);
});

test("the serialized answer stays below the response size cap", async () => {
  const lines = Array.from({ length: 800 }, (_, index) => {
    const text = `${String(index).padStart(3, "0")} ${"x".repeat(296)}`;
    const minutes = String(Math.floor(index / 60)).padStart(2, "0");
    const seconds = String(index % 60).padStart(2, "0");
    return `<p begin="00:${minutes}:${seconds}.000"><span>${text}</span></p>`;
  }).join("");
  const ttml = `<tt><body><div>${lines}</div></body></tt>`;
  installKino({ primary: reply(200, { ttml }) });

  const result = await lyrics({ title: "Song", artist: "Artist" });

  assert.ok(result.synced.length < 800);
  assert.ok(JSON.stringify(result).length <= 100000);
});
