import { test, expect } from "bun:test";
import { resolveBatch } from "./fetch-commons-images.js";

// A fake `imageinfo` response builder. Returns a Response-like object.
/** @param {unknown} payload */
function fakeApi(payload) {
  return () => Promise.resolve(Response.json(payload));
}

test("resolveBatch maps requested filenames to their rendition URL", async () => {
  const fetchImpl = fakeApi({
    query: {
      pages: {
        100: {
          title: "File:EB1911 - Heart - Formation of Septa.png",
          imageinfo: [
            { thumburl: "https://upload/.../Septa.png", url: "https://upload/.../Septa-orig.png" },
          ],
        },
      },
    },
  });
  const map = await resolveBatch(["EB1911 - Heart - Formation of Septa.png"], 1024, fetchImpl);
  // Prefers thumburl (the width-capped rendition) over the original.
  expect(map.get("EB1911 - Heart - Formation of Septa.png")).toBe("https://upload/.../Septa.png");
});

test("resolveBatch with width<=0 requests NO thumbnail and returns the full-res original", async () => {
  // The Omnia Images disc ships originals — width 0 must omit iiurlwidth so
  // Commons never generates a reduced rendition, and the returned url is ii.url.
  let requestedUrl = "";
  const fetchImpl = /** @param {string} url */ (url) => {
    requestedUrl = url;
    return Promise.resolve(
      Response.json({
        query: {
          pages: {
            100: {
              title: "File:EB1911 - Heart - Formation of Septa.png",
              imageinfo: [{ url: "https://upload/.../Septa-orig.png" }],
            },
          },
        },
      }),
    );
  };
  const map = await resolveBatch(["EB1911 - Heart - Formation of Septa.png"], 0, fetchImpl);
  expect(requestedUrl).not.toContain("iiurlwidth");
  expect(map.get("EB1911 - Heart - Formation of Septa.png")).toBe(
    "https://upload/.../Septa-orig.png",
  );
});

test("resolveBatch follows title normalization + redirects back to the requested name", async () => {
  // We asked for "Gray 1234.png"; the API normalized it to "Gray_1234.png",
  // which redirected to "Gray1234 renamed.png". The result must still key on
  // the ORIGINAL filename we asked for.
  const fetchImpl = fakeApi({
    query: {
      normalized: [{ from: "File:Gray 1234.png", to: "File:Gray_1234.png" }],
      redirects: [{ from: "File:Gray_1234.png", to: "File:Gray1234 renamed.png" }],
      pages: {
        7: {
          title: "File:Gray1234 renamed.png",
          imageinfo: [{ url: "https://upload/.../Gray1234.png" }],
        },
      },
    },
  });
  const map = await resolveBatch(["Gray 1234.png"], 1024, fetchImpl);
  expect(map.get("Gray 1234.png")).toBe("https://upload/.../Gray1234.png");
});

test("resolveBatch omits files Commons no longer hosts (missing pages)", async () => {
  const fetchImpl = fakeApi({
    query: {
      pages: {
        "-1": { title: "File:Gone.png", missing: "" },
        9: { title: "File:Here.png", imageinfo: [{ url: "https://upload/.../Here.png" }] },
      },
    },
  });
  const map = await resolveBatch(["Gone.png", "Here.png"], 1024, fetchImpl);
  expect(map.has("Gone.png")).toBe(false);
  expect(map.get("Here.png")).toBe("https://upload/.../Here.png");
});

test("resolveBatch retries when MediaWiki returns an error object on a 200 (maxlag)", async () => {
  let calls = 0;
  const fetchImpl = () => {
    calls++;
    if (calls === 1)
      return Promise.resolve(Response.json({ error: { code: "maxlag", info: "lag" } }));
    return Promise.resolve(
      Response.json({
        query: { pages: { 1: { title: "File:A.png", imageinfo: [{ url: "u" }] } } },
      }),
    );
  };
  const map = await resolveBatch(["A.png"], 1024, fetchImpl);
  expect(calls).toBe(2);
  expect(map.get("A.png")).toBe("u");
}, 15000);

test("resolveBatch retries on a transient throttle then succeeds", async () => {
  let calls = 0;
  const fetchImpl = () => {
    calls++;
    if (calls === 1) return Promise.resolve(Response.json({}, { status: 429 }));
    return Promise.resolve(
      Response.json({
        query: { pages: { 1: { title: "File:A.png", imageinfo: [{ url: "u" }] } } },
      }),
    );
  };
  const map = await resolveBatch(["A.png"], 1024, fetchImpl);
  expect(calls).toBe(2);
  expect(map.get("A.png")).toBe("u");
}, 15000);
