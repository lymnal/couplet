/* Run with: node --test    (no dependencies, no build step)
 *
 * These cover the logic that fails quietly rather than loudly: dates across
 * month/year/DST boundaries, streaks, and the last-write-wins rule that
 * decides whose change survives when both phones write at once.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import {
  applyDeckContent,
  validateDeck,
  otherSlot,
  dayKeyFor,
  prevDay,
  hashStr,
  ritualMap,
  ritualStreak,
  shouldApplyRemote,
  inkSubjectFor,
  inkCurrentIdx,
  inkSeal,
  inkUnseal,
  renderInkPrompt,
  pickTanglePuzzle,
  pickUnusedWord,
  pickAttuneSpectrums,
  inkDealPool,
  duetStreakAfterWin,
  validTz,
  tidyName,
  describeGuess,
  relativeAgo,
  inkShareCard,
  attuneShareCard,
  appendDuetLog,
  longestRitualStreak,
  parlorReview,
  reviewShareCard,
  bookOfNightsText,
  persistRpc,
  QUEUE_KEY,
  QUEUE_MAX,
  queueKey,
  enqueue,
  settleQueue,
  KEEPSAKE_MAX,
  randomRoom,
  serialRunner,
} from "./lib.js";

test("otherSlot flips both ways", () => {
  assert.equal(otherSlot("A"), "B");
  assert.equal(otherSlot("B"), "A");
});

test("dayKeyFor uses New York, not UTC", () => {
  /* 9pm ET on Aug 5 is already Aug 6 in UTC — the parlor's night must
     still be the 5th, or Four Things lands on the wrong day */
  const ninePmEt = new Date("2026-08-06T01:30:00Z");
  assert.equal(dayKeyFor(ninePmEt), "2026-08-05");
});

test("dayKeyFor honors the parlor's own zone", () => {
  /* the same instant is already the 6th in Tokyo */
  const ninePmEt = new Date("2026-08-06T01:30:00Z");
  assert.equal(dayKeyFor(ninePmEt, "Asia/Tokyo"), "2026-08-06");
  assert.equal(dayKeyFor(ninePmEt, "Europe/London"), "2026-08-06");
  assert.equal(dayKeyFor(ninePmEt, "America/Los_Angeles"), "2026-08-05");
});

test("validTz trusts only zones Intl can use", () => {
  assert.equal(validTz("Asia/Tokyo"), true);
  assert.equal(validTz("UTC"), true);
  assert.equal(validTz("Mars/Olympus"), false);
  assert.equal(validTz(""), false);
  assert.equal(validTz(null), false);
  assert.equal(validTz(42), false);
});

test("dayKeyFor holds through a DST change", () => {
  /* 1am ET on the spring-forward morning */
  const duringDst = new Date("2026-03-08T06:30:00Z");
  assert.equal(dayKeyFor(duringDst), "2026-03-08");
});

test("prevDay crosses month, year and leap-day boundaries", () => {
  assert.equal(prevDay("2026-08-01"), "2026-07-31");
  assert.equal(prevDay("2026-01-01"), "2025-12-31");
  assert.equal(prevDay("2028-03-01"), "2028-02-29"); // leap year
  assert.equal(prevDay("2027-03-01"), "2027-02-28");
});

test("prevDay survives the DST boundary", () => {
  /* the noon-UTC anchor exists precisely so this can't shift a day */
  assert.equal(prevDay("2026-03-08"), "2026-03-07");
  assert.equal(prevDay("2026-11-01"), "2026-10-31");
});

test("hashStr is stable and unsigned — both phones must agree", () => {
  assert.equal(hashStr("tangle:2026-08-06"), hashStr("tangle:2026-08-06"));
  assert.notEqual(hashStr("tangle:2026-08-06"), hashStr("tangle:2026-08-07"));
  assert.ok(hashStr("anything") >= 0);
  assert.ok(Number.isInteger(hashStr("anything")));
});

const rows = (...days) =>
  days.flatMap(([day, slots]) => slots.map((slot) => ({ day, slot })));

test("ritualMap groups by day and slot", () => {
  const m = ritualMap(rows(["2026-08-05", ["A", "B"]]));
  assert.equal(m["2026-08-05"].A.slot, "A");
  assert.equal(m["2026-08-05"].B.slot, "B");
});

test("streak counts only nights where both sealed", () => {
  const r = rows(
    ["2026-08-04", ["A", "B"]],
    ["2026-08-05", ["A", "B"]],
    ["2026-08-06", ["A", "B"]],
  );
  assert.equal(ritualStreak(r, "2026-08-06"), 3);
});

test("a half-finished tonight does not break the streak", () => {
  /* only one of you has sealed today — yesterday's streak must still stand,
     otherwise the number flickers down every evening until you both post */
  const r = rows(
    ["2026-08-04", ["A", "B"]],
    ["2026-08-05", ["A", "B"]],
    ["2026-08-06", ["A"]],
  );
  assert.equal(ritualStreak(r, "2026-08-06"), 2);
});

test("a missed night ends the streak", () => {
  const r = rows(["2026-08-01", ["A", "B"]], ["2026-08-06", ["A", "B"]]);
  assert.equal(ritualStreak(r, "2026-08-06"), 1);
});

test("no history is a streak of zero", () => {
  assert.equal(ritualStreak([], "2026-08-06"), 0);
});

test("newer rev wins", () => {
  const cur = { rev: 5, updatedAt: "2026-08-06T10:00:00Z" };
  assert.equal(
    shouldApplyRemote(cur, { rev: 6, updatedAt: "2026-08-06T09:00:00Z" }),
    true,
  );
});

test("older rev loses even with a newer clock", () => {
  /* a device with a fast clock must not be able to resurrect stale state */
  const cur = { rev: 5, updatedAt: "2026-08-06T10:00:00Z" };
  assert.equal(
    shouldApplyRemote(cur, { rev: 4, updatedAt: "2026-08-06T23:59:00Z" }),
    false,
  );
});

test("equal rev falls back to the timestamp", () => {
  const cur = { rev: 5, updatedAt: "2026-08-06T10:00:00Z" };
  assert.equal(
    shouldApplyRemote(cur, { rev: 5, updatedAt: "2026-08-06T10:00:01Z" }),
    true,
  );
  assert.equal(
    shouldApplyRemote(cur, { rev: 5, updatedAt: "2026-08-06T09:59:59Z" }),
    false,
  );
});

test("a missing incoming doc is never applied", () => {
  assert.equal(shouldApplyRemote({ rev: 1, updatedAt: "x" }, null), false);
});

test("inklings alternates who answers", () => {
  assert.equal(inkSubjectFor(0, "A"), "A");
  assert.equal(inkSubjectFor(1, "A"), "B");
  assert.equal(inkSubjectFor(2, "A"), "A");
  assert.equal(inkSubjectFor(1, "B"), "A");
});

test("current card skips resolved ones and reports completion", () => {
  const judged = [{ match: true }, { match: false }, null, null, null];
  assert.equal(
    inkCurrentIdx([0, 1, 2, 3, 4], (i) => judged[i]),
    2,
  );
  assert.equal(
    inkCurrentIdx([0, 1], (i) => [{ match: true }, { match: false }][i]),
    -1,
  );
});

test("a card that is answered but unjudged is still the current one", () => {
  /* match null means both sealed, nobody has said yes/no yet */
  const rowsIn = [{ truth: "x", guess: "y", match: null }];
  assert.equal(
    inkCurrentIdx([0], (i) => rowsIn[i]),
    0,
  );
});

test("sealing round-trips emoji and accents", () => {
  for (const s of ["tiny candles", "café ☕", "🎂 her birthday", "ñandú"]) {
    assert.equal(inkUnseal(inkSeal(s)), s);
  }
});

test("unsealing garbage returns it rather than throwing", () => {
  assert.equal(inkUnseal("not base64 !!"), "not base64 !!");
});

test("prompts substitute both names, every occurrence", () => {
  assert.equal(
    renderInkPrompt("What would @S order? Would @P know?", "Ana", "Leo"),
    "What would Ana order? Would Leo know?",
  );
  assert.equal(
    renderInkPrompt("@S and @S again", "Jo", "Sam"),
    "Jo and Jo again",
  );
});

test("prompts degrade gracefully when a name is missing", () => {
  assert.equal(renderInkPrompt("@S is here", null, null), "they is here");
  assert.equal(renderInkPrompt(undefined, "A", "B"), "");
});

test("tangle serves the daily puzzle when it's unseen", () => {
  assert.deepEqual(pickTanglePuzzle(7, 10, {}), { id: 7, playedIds: [] });
});

test("tangle walks past solved and played puzzles", () => {
  /* the bug this guards: "next puzzle" re-serving the same daily with a
     fresh shuffle, which read as a shuffle button */
  const r = pickTanglePuzzle(7, 10, { solvedIds: [7, 8], playedIds: [9] });
  assert.equal(r.id, 0);
});

test("tangle never re-serves the puzzle on screen", () => {
  const r = pickTanglePuzzle(7, 10, {
    solvedIds: [],
    playedIds: [],
    currentId: 7,
  });
  assert.equal(r.id, 8);
});

test("tangle recycles once the whole book is seen, without a repeat", () => {
  const all = [...Array(10).keys()];
  const r = pickTanglePuzzle(7, 10, { solvedIds: all, currentId: 3 });
  assert.equal(r.id, 4);
  assert.deepEqual(r.playedIds, []); // fresh cycle
});

test("duet walks past used words and wraps", () => {
  const words = ["apple", "berry", "cider", "dates"];
  assert.equal(pickUnusedWord(words, new Set(["cider"]), null, 2), "dates");
  assert.equal(pickUnusedWord(words, new Set(["dates"]), null, 3), "apple");
});

test("duet never re-serves the word on the board, even exhausted", () => {
  const words = ["apple", "berry"];
  const used = new Set(words);
  assert.equal(pickUnusedWord(words, used, "apple", 0), "berry");
});

test("attune picks are distinct and avoid used spectrums", () => {
  const seq = [0.0, 0.0, 0.5, 0.5, 0.99, 0.99, 0.2, 0.4, 0.6, 0.8, 0.1, 0.3];
  let k = 0;
  const rng = () => seq[k++ % seq.length];
  const { picks, used } = pickAttuneSpectrums(10, [0, 1, 2], 3, rng);
  assert.equal(new Set(picks).size, 3);
  assert.ok(picks.every((i) => ![0, 1, 2].includes(i)));
  assert.ok(picks.every((i) => used.includes(i)));
});

test("attune resets the cycle when too few spectrums remain", () => {
  /* only 2 unseen of 5 but a session needs 3 — the pool must recycle */
  let k = 0;
  const seq = [0.1, 0.5, 0.9, 0.3, 0.7];
  const { picks } = pickAttuneSpectrums(
    5,
    [0, 1, 2],
    3,
    () => seq[k++ % seq.length],
  );
  assert.equal(new Set(picks).size, 3);
});

test("inklings deals unseen cards while any remain", () => {
  assert.deepEqual(inkDealPool(6, [0, 1, 2], [], 3), [3, 4, 5]);
});

test("inklings recycles a dry deck but never tonight's cards", () => {
  /* the bug this guards: "deal 5 more" near deck exhaustion re-dealing a
     card answered earlier the same evening */
  const pool = inkDealPool(6, [0, 1, 2, 3, 4], [3, 4], 3);
  assert.deepEqual(pool, [0, 1, 2, 5]);
});

test("duet streak grows only across consecutive days", () => {
  assert.equal(duetStreakAfterWin(4, "2026-08-11", "2026-08-12"), 5);
  /* a skipped day starts over at 1 — a streak should mean what it says */
  assert.equal(duetStreakAfterWin(4, "2026-08-09", "2026-08-12"), 1);
});

test("a streak from before tracking existed is grandfathered", () => {
  /* live rooms have real streaks but no lastWinDay on record — zeroing
     them on upgrade would be cruel */
  assert.equal(duetStreakAfterWin(12, null, "2026-08-12"), 13);
  assert.equal(duetStreakAfterWin(12, undefined, "2026-08-12"), 13);
});

test("possessive reads grammatically with and without a name", () => {
  assert.equal(
    renderInkPrompt("What's on @S's wallpaper?", "Ana", "Leo"),
    "What's on Ana's wallpaper?",
  );
  /* the bug this guards: "they's phone wallpaper" */
  assert.equal(
    renderInkPrompt("What's on @S's wallpaper?", null, null),
    "What's on their wallpaper?",
  );
});

/* ---------------- decks ---------------- */

const mkContent = () => {
  const live = {
    tangle: [{ groups: [] }],
    inklings: ["What's @S's usual?"],
    spectrums: [["Hot", "Cold"]],
    fourLeads: ["What four things?"],
    duetAnswers: [],
  };
  const pristine = {
    tangle: [...live.tangle],
    inklings: [...live.inklings],
    spectrums: [...live.spectrums],
    fourLeads: [...live.fourLeads],
    duetAnswers: [],
  };
  return { live, pristine };
};

test("applyDeckContent replaces in place and keeps array identity", () => {
  const { live, pristine } = mkContent();
  const tangleRef = live.tangle;
  const custom = applyDeckContent(live, pristine, {
    inklings: ["Would @S do it?", "Could @S resist?"],
  });
  assert.equal(live.tangle, tangleRef); // same object, games keep their alias
  assert.equal(live.inklings.length, 2);
  assert.deepEqual(custom, {
    tangle: false,
    inklings: true,
    spectrums: false,
    fourLeads: false,
    duetAnswers: false,
  });
});

test("applyDeckContent with null restores pristine content", () => {
  const { live, pristine } = mkContent();
  applyDeckContent(live, pristine, {
    spectrums: [["A", "B"]],
    fourLeads: ["x?"],
  });
  applyDeckContent(live, pristine, null);
  assert.deepEqual(live.spectrums, pristine.spectrums);
  assert.deepEqual(live.fourLeads, pristine.fourLeads);
});

test("applyDeckContent ignores empty or non-array keys", () => {
  const { live, pristine } = mkContent();
  const custom = applyDeckContent(live, pristine, {
    tangle: [],
    inklings: "nope",
  });
  assert.equal(custom.tangle, false);
  assert.equal(custom.inklings, false);
  assert.deepEqual(live.inklings, pristine.inklings);
});

test("validateDeck accepts a partial deck and rejects junk", () => {
  assert.equal(validateDeck({ inklings: ["What's @S's usual?"] }).length, 0);
  assert.ok(validateDeck(null).length);
  assert.ok(validateDeck({}).length); // replaces nothing
  assert.ok(validateDeck({ inklings: ["no placeholder"] }).length);
  assert.ok(validateDeck({ spectrums: [["only left"]] }).length);
});

test("validateDeck enforces tangle shape and 16 unique words", () => {
  const g = (t, w) => ({ title: t, words: w });
  const ok = {
    tangle: [
      {
        groups: [
          g("A", ["ONE", "TWO", "THREE", "FOUR"]),
          g("B", ["FIVE", "SIX", "SEVEN", "EIGHT"]),
          g("C", ["NINE", "TEN", "ELEVEN", "TWELVE"]),
          g("D", ["THIRTEEN", "FOURTEEN", "FIFTEEN", "SIXTEEN"]),
        ],
      },
    ],
  };
  assert.equal(validateDeck(ok).length, 0);
  const dupes = JSON.parse(JSON.stringify(ok));
  dupes.tangle[0].groups[3].words[3] = "one"; // case-insensitive collision
  assert.ok(validateDeck(dupes).length);
  const short = JSON.parse(JSON.stringify(ok));
  short.tangle[0].groups.pop();
  assert.ok(validateDeck(short).length);
});

/* ---------------- share cards ---------------- */

import { duetShareCard, tangleShareCard } from "./lib.js";

test("duetShareCard renders spoiler-free grid with couple framing", () => {
  const card = duetShareCard(
    [
      ["x", "y", "x", "x", "g"],
      ["g", "g", "g", "g", "g"],
    ],
    12,
    "https://example.test/",
  );
  assert.ok(card.includes("in 2, together"));
  assert.ok(card.includes("streak 12"));
  assert.ok(card.includes("🖤💛🖤🖤💚\n💚💚💚💚💚"));
  assert.ok(card.includes("https://example.test/"));
  assert.ok(!card.match(/[A-Z]{5}/)); // never leaks the answer
});

test("duetShareCard omits streak when there is none to brag about", () => {
  assert.ok(!duetShareCard([[..."ggggg"]], 1, "u").includes("streak"));
});

test("tangleShareCard renders solve order in the connections palette", () => {
  const card = tangleShareCard([3, 0, 1, 2], 0, 85, "u");
  assert.ok(card.startsWith("Couplet Tangle #85"));
  assert.ok(card.includes("not a single miss"));
  assert.ok(card.includes("💜💜💜💜\n💛💛💛💛\n💚💚💚💚\n💙💙💙💙"));
  assert.ok(tangleShareCard([0], 1, 1, "u").includes("1 miss ♥"));
  assert.ok(tangleShareCard([0], 2, 1, "u").includes("2 misses"));
});

test("validateDeck checks duet answers: five letters, no repeats", () => {
  assert.deepEqual(validateDeck({ duetAnswers: ["latte", "STEAM"] }), []);
  const bad = validateDeck({ duetAnswers: ["four", "latte", "Latte", 5, "café1"] });
  assert.equal(bad.length, 4);
  assert.match(bad[0], /duetAnswers\[0\]/);
  assert.match(bad[1], /repeats/);
});

test("applyDeckContent installs duet answers and clears them without a deck", () => {
  const { live, pristine } = mkContent();
  const ref = live.duetAnswers;
  const custom = applyDeckContent(live, pristine, { duetAnswers: ["storm"] });
  assert.equal(live.duetAnswers, ref);
  assert.deepEqual(live.duetAnswers, ["storm"]);
  assert.equal(custom.duetAnswers, true);
  applyDeckContent(live, pristine, null);
  assert.deepEqual(live.duetAnswers, []);
});

/* ---------------- names, narration, brags ---------------- */

test("tidyName trims, caps, and rejects non-strings", () => {
  assert.equal(tidyName("  Ana "), "Ana");
  assert.equal(tidyName("a".repeat(40)).length, 14);
  assert.equal(tidyName(""), null);
  assert.equal(tidyName("   "), null);
  assert.equal(tidyName({ evil: 1 }), null);
  assert.equal(tidyName(null), null);
});

test("describeGuess narrates a scored row", () => {
  const s = describeGuess("storm", ["x", "x", "g", "y", "x"], "Ana");
  assert.match(s, /^Ana guessed STORM: /);
  assert.match(s, /O correct/);
  assert.match(s, /R in the word/);
  assert.match(s, /M not in the word$/);
});

test("relativeAgo is coarse and never negative", () => {
  const now = Date.parse("2026-09-02T20:00:00Z");
  const at = (s) => new Date(now - s * 1000).toISOString();
  assert.equal(relativeAgo(at(30), now), "just now");
  assert.equal(relativeAgo(at(-30), now), "just now"); // a fast clock
  assert.equal(relativeAgo(at(5 * 60), now), "5 min ago");
  assert.equal(relativeAgo(at(3 * 3600), now), "3 h ago");
  assert.equal(relativeAgo(at(26 * 3600), now), "yesterday");
  assert.equal(relativeAgo(at(3 * 86400), now), "3 days ago");
  assert.equal(typeof relativeAgo(at(40 * 86400), now), "string");
  assert.equal(relativeAgo("garbage", now), null);
});

test("inklings brag card counts hearts and carries the door", () => {
  const card = inkShareCard(4, 5, "https://x.test/");
  assert.match(card, /4 of 5/);
  assert.match(card, /💛💛💛💛🖤/);
  assert.match(card, /https:\/\/x\.test\/$/);
  assert.match(inkShareCard(5, 5, "u"), /apparently/);
  assert.match(inkShareCard(1, 5, "u"), /research/);
});

test("attune brag card lights the dial in proportion", () => {
  const card = attuneShareCard(24, 28, "on the same wavelength", "u");
  assert.match(card, /24\/28/);
  assert.match(card, /💚💚💚💚💚💚🖤/);
  assert.ok(attuneShareCard(0, 28, "beautiful strangers", "u").includes("🖤".repeat(7)));
});

test("the book of words is newest-first and capped", () => {
  const e = (w) => ({ d: "2026-09-02", w, n: 3, won: true, mode: "daily" });
  assert.deepEqual(appendDuetLog(undefined, e("a")), [e("a")]);
  assert.deepEqual(appendDuetLog("junk", e("a")), [e("a")]);
  assert.deepEqual(appendDuetLog([e("a")], e("b")).map((x) => x.w), ["b", "a"]);
  const full = Array.from({ length: 3 }, (_, i) => e(String(i)));
  const next = appendDuetLog(full, e("new"), 3);
  assert.equal(next.length, 3);
  assert.equal(next[0].w, "new");
  assert.equal(next[2].w, "1");
});

/* ---------------- the parlor, in review ---------------- */

const night = (day, slot, items = ["a", "b", "c", "d"]) => ({ day, slot, items });

test("longest streak counts only consecutive both-sealed nights", () => {
  const rows = [
    night("2026-08-01", "A"), night("2026-08-01", "B"),
    night("2026-08-02", "A"), night("2026-08-02", "B"),
    night("2026-08-03", "A"),                              // half a night
    night("2026-08-05", "A"), night("2026-08-05", "B"),
  ];
  assert.equal(longestRitualStreak(rows), 2);
  assert.equal(longestRitualStreak([]), 0);
});

test("parlorReview counts what the parlor holds and finds its first day", () => {
  const r = parlorReview({
    ritual: [night("2026-08-10", "A"), night("2026-08-10", "B"), night("2026-08-11", "A")],
    inklings: [{ day: "2026-08-09", match: true }, { day: "2026-08-09", match: false }, { day: "2026-08-09", match: null }],
    notes: [{ at: "2026-08-12T10:00:00Z" }],
    state: { duetLog: [{ d: "2026-08-10", won: true, n: 3 }, { d: "2026-08-11", won: false, n: 6 }], stats: { tangleWins: 2, tanglePerfect: 1, attunePoints: 20, attuneRounds: 7 } },
    today: "2026-09-01",
  });
  assert.equal(r.since, "2026-08-09");
  assert.equal(r.nights, 1);
  assert.equal(r.thingsWritten, 12);
  assert.equal(r.wordsGot, 1);
  assert.equal(r.wordsPlayed, 2);
  assert.equal(r.bestGuess, 3);
  assert.equal(r.tangles, 2);
  assert.equal(r.inTune, 71);
  assert.equal(r.known, 50);
  assert.equal(r.cards, 2);
  assert.equal(r.notes, 1);
});

test("an empty parlor reviews without blowing up", () => {
  const r = parlorReview({ today: "2026-09-01" });
  assert.equal(r.since, "2026-09-01");
  assert.equal(r.bestGuess, null);
  assert.equal(r.inTune, null);
  assert.match(reviewShareCard(r, null, "u"), /just opened/);
});

test("review brag names the pair and skips empty stats", () => {
  const card = reviewShareCard({ since: "2026-08-01", nights: 12, longestStreak: 5, wordsGot: 0, tangles: 3, known: 80 }, { A: "Ana", B: "Leo" }, "https://x.test/");
  assert.match(card, /Ana & Leo, since 2026-08-01/);
  assert.match(card, /12 nights of four things · a 5-night streak · 3 tangles untangled · 80% known/);
  assert.doesNotMatch(card, /words/);
});

test("the book of nights reads in order with names", () => {
  const txt = bookOfNightsText([night("2026-08-02", "B", ["soup"]), night("2026-08-01", "A", ["rain", "you"])], { A: "Ana", B: "Leo" });
  const lines = txt.split("\n");
  assert.equal(lines[0], "THE BOOK OF NIGHTS");
  assert.ok(lines.indexOf("2026-08-01") < lines.indexOf("2026-08-02"));
  assert.ok(txt.includes("  Ana\n    · rain\n    · you"));
  assert.ok(txt.includes("  Leo\n    · soup"));
});

/* ---- the service worker's navigation cache ----
 * sw.js is not a module, so it runs here in a vm sandbox with a fake Cache
 * Storage and network. What's under test is the promise in the README: the
 * installed app opens to the game with no signal, whatever page was opened
 * last. */
const SCOPE = "https://lymnal.github.io/couplet/";
function workerHarness() {
  const store = new Map();
  const keyOf = (r) => new URL(typeof r === "string" ? r : r.url, SCOPE).href;
  const cache = {
    add: async () => {},
    put: async (req, res) => void store.set(keyOf(req), res),
    match: async (req) => store.get(keyOf(req)),
  };
  const handlers = {};
  const self = {
    registration: { scope: SCOPE },
    addEventListener: (type, fn) => (handlers[type] = fn),
    skipWaiting: () => {},
    clients: { claim: () => {} },
  };
  let net = null;
  vm.runInNewContext(readFileSync(new URL("./sw.js", import.meta.url), "utf8"), {
    self,
    URL,
    location: new URL("sw.js", SCOPE),
    fetch: (req) => net(req),
    caches: { open: async () => cache, match: cache.match, keys: async () => [], delete: async () => true },
  });
  /* navigate to `path` (relative to the scope); status 0 means no signal */
  return async function navigate(path, status = 200) {
    const url = new URL(path, SCOPE).href;
    net = () =>
      status
        ? Promise.resolve({ ok: status < 400, status, page: path, clone() { return this; } })
        : Promise.reject(new TypeError("offline"));
    let reply;
    handlers.fetch({ request: { method: "GET", mode: "navigate", url }, respondWith: (p) => (reply = p) });
    const res = await reply;
    await new Promise((r) => setImmediate(r)); // let the cache write land
    return res?.page;
  };
}

test("sw: opening a non-shell page never replaces the offline app", async () => {
  const nav = workerHarness();
  await nav("./");
  await nav("privacy.html");
  assert.equal(await nav("./", 0), "./");
});

test("sw: a 404 navigation is never cached as the offline app", async () => {
  const nav = workerHarness();
  await nav("./");
  await nav("no-such-page", 404);
  assert.equal(await nav("./", 0), "./");
});

test("sw: offline, a visited page serves itself and anything else gets the shell", async () => {
  const nav = workerHarness();
  await nav("privacy.html");
  await nav("./?room=ABCDEFGH");
  assert.equal(await nav("privacy.html", 0), "privacy.html");
  assert.equal(await nav("trailer.html", 0), "./?room=ABCDEFGH");
});

/* ---- the offline queue ----
 * A flush awaits each saved write in turn, and a write that fails meanwhile
 * is appended to the same queue. Settling must remove only what went
 * through, never whatever arrived while it was busy. */
const qItem = (id, fn = "add_note") => ({ id, fn, args: { p_id: id }, at: 1 });

test("settleQueue keeps items enqueued during a flush", () => {
  const snapshot = [qItem("a"), qItem("b")];
  const succeeded = snapshot.map(queueKey);
  const now = enqueue(snapshot, qItem("c")); // saved while the flush ran
  assert.deepEqual(settleQueue(now, succeeded), [qItem("c")]);
});

test("settleQueue removes only succeeded items", () => {
  const q = [qItem("a"), qItem("b"), qItem("c")];
  assert.deepEqual(settleQueue(q, [queueKey(q[1])]), [qItem("a"), qItem("c")]);
  assert.deepEqual(settleQueue(q, []), q);
});

test("queueKey falls back for legacy items without id", () => {
  const legacy = { fn: "put_ritual", args: { p_day: "2026-10-01" }, at: 1759300000000 };
  assert.equal(queueKey(legacy), '1759300000000|put_ritual|{"p_day":"2026-10-01"}');
  assert.equal(queueKey(qItem("x")), "x");
  assert.deepEqual(settleQueue([legacy, qItem("x")], [queueKey(legacy)]), [qItem("x")]);
});

test("enqueue caps the queue at 50 keeping the newest", () => {
  assert.equal(QUEUE_MAX, 50);
  let q = [];
  for (let i = 0; i < 60; i++) q = enqueue(q, qItem(String(i)));
  assert.equal(q.length, 50);
  assert.equal(q[0].id, "10");
  assert.equal(q.at(-1).id, "59");
});

/* ---- parlor codes and the photo cap ---- */
test("randomRoom returns 8 chars from the room alphabet", () => {
  for (let i = 0; i < 200; i++)
    assert.match(randomRoom(), /^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{8}$/);
});

test("randomRoom rejects bytes >= 248", () => {
  /* 31 symbols: a byte of 248 or more would favour the first eight of them */
  const seq = [255, 248, 0, 1, 2, 3, 4, 5, 6, 7];
  let i = 0;
  const rng = (n) => Uint8Array.from({ length: n }, () => seq[i++ % seq.length]);
  const code = randomRoom(rng);
  assert.equal(code[0], "A");
  assert.equal(code, "ABCDEFGH");
  assert.equal(randomRoom(() => Uint8Array.from({ length: 8 }, () => 247)), "99999999");
});

test("the photo cap matches the server's keepsake limit", () => {
  const sql = readFileSync(new URL("./supabase/setup.sql", import.meta.url), "utf8");
  assert.equal(KEEPSAKE_MAX, Number(sql.match(/length\(p_data\) > (\d+)/)[1]));
});

/* ---- one flush at a time, and nothing left waiting ----
 * flushQueue is wrapped in serialRunner: a call while a flush is running
 * must not start a second copy, but it must not be dropped either, or a
 * write queued during the flush waits until the app is opened again. */
const tick = () => new Promise((r) => setImmediate(r));
function gatedTask() {
  const gates = [];
  let runs = 0;
  const task = () => {
    runs++;
    return new Promise((res, rej) => gates.push({ res, rej }));
  };
  return { task, gates, runs: () => runs };
}

test("serialRunner coalesces calls made mid-run into one re-run", async () => {
  const g = gatedTask();
  const run = serialRunner(g.task);
  const first = run();
  assert.equal(run(), first); // mid-run calls share the running promise
  run();
  await tick();
  assert.equal(g.runs(), 1);
  g.gates[0].res();
  await first;
  await tick();
  assert.equal(g.runs(), 2); // exactly one re-run for both mid-run calls
  g.gates[1].res();
  await tick();
  assert.equal(g.runs(), 2);
});

test("serialRunner runs once when nothing arrives mid-run", async () => {
  const g = gatedTask();
  const run = serialRunner(g.task);
  const p = run();
  await tick();
  g.gates[0].res();
  await p;
  await tick();
  assert.equal(g.runs(), 1);
  run(); // a later call starts a fresh run
  await tick();
  assert.equal(g.runs(), 2);
});

test("serialRunner re-runs even when the run fails", async () => {
  const g = gatedTask();
  const run = serialRunner(g.task);
  const p = run();
  run();
  await tick();
  g.gates[0].rej(new Error("network"));
  await assert.rejects(p, /network/);
  await tick();
  assert.equal(g.runs(), 2);
  g.gates[1].res();
});

test("a synced RPC never opens device storage", async () => {
  const result = await persistRpc(async () => ({ error: null }), "save_note", {},
    () => assert.fail("storage accessed"), () => assert.fail("network failure"));
  assert.equal(result, "synced");
});

test("an offline note is queued only after storage accepts the full write", async () => {
  const values = new Map();
  const storage = { getItem: k => values.get(k), setItem: (k, v) => values.set(k, v) };
  const args = { p_body: "keep this note", p_id: "n1" };
  const send = async () => ({ error: new Error("offline") });
  const save = getStorage => persistRpc(send, "save_note", args, getStorage, () => {});
  assert.equal(await save(() => storage), "queued");
  assert.deepEqual(JSON.parse(values.get(QUEUE_KEY))[0].args, args);
  assert.equal(await save(() => ({ ...storage, setItem() { throw Error("quota"); } })), "unsaved");
  assert.equal(await save(() => { throw Error("blocked"); }), "unsaved");
  assert.equal(await save(null), "unsaved");
  assert.equal(JSON.parse(values.get(QUEUE_KEY)).length, 1);
});

test("a full queue preserves previously confirmed offline saves", async () => {
  const existing = JSON.stringify(Array.from({ length: QUEUE_MAX }, (_, n) => qItem(String(n))));
  let wrote = false;
  const result = await persistRpc(async () => { throw Error("offline"); }, "save_four", {},
    () => ({ getItem: () => existing, setItem() { wrote = true; } }), () => {});
  assert.equal(result, "unsaved");
  assert.equal(wrote, false);
});
