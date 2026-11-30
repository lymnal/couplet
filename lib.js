/* Couplet — © 2026 lymnal. PolyForm Noncommercial 1.0.0 (see /LICENSE).
   Not licensed as AI/ML training, fine-tuning, evaluation, or retrieval data;
   text-and-data-mining rights reserved (/.well-known/tdmrep.json). */
/* Pure logic, lifted out of app.js so it can be tested without a browser.
 * Nothing in here touches the DOM, the network, or module state — if a
 * function needs `state` or `me`, it takes them as arguments.
 *
 * These are the parts that are easy to get quietly wrong: date maths across
 * month boundaries and DST, streak counting, the last-write-wins comparison
 * that decides whose change survives, and whose turn it is in Inklings.
 */

export const otherSlot = (s) => (s === "A" ? "B" : "A");
export const slotClass = (s) => (s === "A" ? "p-a" : "p-b");

/* The parlor's day starts in the parlor's own timezone, never UTC — a 9pm
   entry must not land on tomorrow's date. The zone is recorded on the room
   when it's made (see parlorTz in app.js); the default here is the zone the
   app was born in, which parlors older than that field still use. */
export const LEGACY_TZ = "America/New_York";
export const dayKeyFor = (date, tz = LEGACY_TZ) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(date);

/* a zone string is only trusted if Intl can actually use it */
export function validTz(tz) {
  if (typeof tz !== "string" || !tz) return false;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/* noon UTC dodges every DST edge: shifting a date by ±12h can't change the
   calendar day */
export function prevDay(d) {
  const t = new Date(d + "T12:00:00Z");
  t.setUTCDate(t.getUTCDate() - 1);
  return t.toISOString().slice(0, 10);
}

/* FNV-1a — small, fast, and stable across devices, which matters because
   both phones must derive the SAME daily puzzle from the same date string */
export function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/* rows -> { 'YYYY-MM-DD': { A: row, B: row } } */
export function ritualMap(rows) {
  const m = {};
  for (const r of rows ?? []) (m[r.day] ??= {})[r.slot] = r;
  return m;
}

/* consecutive nights where BOTH sealed. Today not being done yet must not
   break the streak — you haven't lost it until yesterday is also missing. */
export function ritualStreak(rows, today) {
  const m = ritualMap(rows);
  const complete = (d) => !!(m[d]?.A && m[d]?.B);
  let d = today;
  if (!complete(d)) d = prevDay(d);
  let n = 0;
  while (complete(d)) {
    n++;
    d = prevDay(d);
  }
  return n;
}

/* Which incoming doc wins. rev first, then timestamp as the tiebreak — this
   is the rule that decides whose edit survives when both phones write. */
export function shouldApplyRemote(current, incoming) {
  if (!incoming) return false;
  if (incoming.rev > current.rev) return true;
  return incoming.rev === current.rev && incoming.updatedAt > current.updatedAt;
}

/* Inklings alternates who answers, starting from whoever the session picked */
export const inkSubjectFor = (idx, startSubject) =>
  idx % 2 === 0 ? startSubject : otherSlot(startSubject);

/* first unresolved card, or -1 when the session is done */
export function inkCurrentIdx(cards, rowFor) {
  for (let i = 0; i < (cards?.length ?? 0); i++) {
    const r = rowFor(i);
    if (!r || r.match === null || r.match === undefined) return i;
  }
  return -1;
}

/* unicode-safe base64 — plain btoa throws on the emoji people actually type */
export const inkSeal = (s) => btoa(unescape(encodeURIComponent(s)));
export const inkUnseal = (s) => {
  try {
    return decodeURIComponent(escape(atob(s)));
  } catch {
    return s;
  }
};

/* ---- game pickers: the "don't repeat what we've played" rules ----
   These all share a failure mode — a pick that quietly re-serves something
   already seen — which is why they live here, under test, instead of in
   app.js against globals. */

/* Tangle: walk forward from the daily anchor to the first puzzle neither
   solved nor played, never re-serving the one on screen. When the whole
   book has been seen, the played cycle resets and play continues in order. */
export function pickTanglePuzzle(
  daily,
  count,
  { solvedIds = [], playedIds = [], currentId = null } = {},
) {
  const played = [...playedIds];
  const seen = new Set([...solvedIds, ...played]);
  for (let step = 0; step < count; step++) {
    const cand = (daily + step) % count;
    if (!seen.has(cand) && cand !== currentId)
      return { id: cand, playedIds: played };
  }
  return {
    id: currentId != null ? (currentId + 1) % count : daily,
    playedIds: [],
  };
}

/* Duet: a bare hash pick repeats a word within ~2 months (birthday problem
   over 2,314 answers) — walk forward past every answer already played.
   Once all are played repeats are earned, but never the word on the board. */
export function pickUnusedWord(words, used, currentWord, start) {
  for (let step = 0; step < words.length; step++) {
    const w = words[(start + step) % words.length];
    if (!used.has(w) && w !== currentWord) return w;
  }
  for (let step = 0; step < words.length; step++) {
    const w = words[(start + step) % words.length];
    if (w !== currentWord) return w;
  }
  return words[start];
}

/* Attune: a session of distinct spectrums avoiding every used one; when too
   few remain for a full session, the used cycle resets */
export function pickAttuneSpectrums(total, usedList, len, rng = Math.random) {
  let used = new Set(usedList ?? []);
  let avail = [...Array(total).keys()].filter((i) => !used.has(i));
  if (avail.length < len) {
    used = new Set();
    avail = [...Array(total).keys()];
  }
  const picks = [];
  while (picks.length < len) {
    const i = avail[Math.floor(rng() * avail.length)];
    if (!picks.includes(i)) picks.push(i);
  }
  picks.forEach((i) => used.add(i));
  return { picks, used: [...used] };
}

/* Inklings: unseen cards first; when the deck runs dry, recycle it — but
   never re-deal a card from tonight's session */
export function inkDealPool(deckSize, usedList, tonightList, perSession) {
  const used = new Set(usedList);
  const pool = [...Array(deckSize).keys()].filter((i) => !used.has(i));
  if (pool.length >= perSession) return pool;
  const tonight = new Set(tonightList);
  return [...Array(deckSize).keys()].filter((i) => !tonight.has(i));
}

/* Duet streak: a missed day breaks the chain. A streak from before this was
   tracked (no lastWinDay on record) is grandfathered, not zeroed. */
export const duetStreakAfterWin = (streak, lastWinDay, day) =>
  lastWinDay == null || lastWinDay === prevDay(day) ? streak + 1 : 1;

/* @S = the person answering, @P = the person guessing.
   "@S's" is handled first so an unnamed player reads "their phone wallpaper"
   rather than the ungrammatical "they's phone wallpaper". */
export const renderInkPrompt = (template, subjectName, partnerName) =>
  (template ?? "")
    .replaceAll("@S's", subjectName ? `${subjectName}'s` : "their")
    .replaceAll("@S", subjectName ?? "they")
    .replaceAll("@P", partnerName ?? "your person");

/* ---------------- decks ----------------
 * A parlor can carry a custom deck: full replacement lists for any of the
 * four content sets. `live` holds the arrays the games actually read (the
 * window globals, aliased at load) — so replacement must mutate IN PLACE,
 * never reassign. Absent or invalid keys fall back to the pristine
 * built-ins, so a partial deck (say, only inklings) is a valid deck. */
export const DECK_KEYS = [
  "tangle",
  "inklings",
  "spectrums",
  "fourLeads",
  "duetAnswers",
];

export function applyDeckContent(live, pristine, deck) {
  const custom = {};
  for (const key of DECK_KEYS) {
    const has = !!deck && Array.isArray(deck[key]) && deck[key].length > 0;
    const src = has ? deck[key] : pristine[key];
    live[key].length = 0;
    live[key].push(...src);
    custom[key] = has;
  }
  return custom;
}

/* Shape checks shared by the app (defensive) and the deck-authoring tools.
 * Returns a list of human-readable problems; empty list = valid. */
export function validateDeck(deck) {
  const problems = [];
  if (!deck || typeof deck !== "object") return ["deck is not an object"];
  if (!DECK_KEYS.some((k) => Array.isArray(deck[k]) && deck[k].length))
    problems.push("deck replaces nothing: include at least one of " + DECK_KEYS.join(", "));
  for (const [i, p] of (deck.tangle ?? []).entries()) {
    const where = `tangle[${i}]`;
    if (!Array.isArray(p?.groups) || p.groups.length !== 4) {
      problems.push(`${where}: needs exactly 4 groups`);
      continue;
    }
    const words = [];
    for (const [j, g] of p.groups.entries()) {
      if (typeof g?.title !== "string" || !g.title.trim())
        problems.push(`${where}.groups[${j}]: missing title`);
      if (!Array.isArray(g?.words) || g.words.length !== 4)
        problems.push(`${where}.groups[${j}] ("${g?.title}"): needs exactly 4 words`);
      else words.push(...g.words.map((w) => String(w).trim().toUpperCase()));
    }
    if (words.length === 16 && new Set(words).size !== 16)
      problems.push(`${where}: the 16 words must be unique`);
  }
  for (const [i, card] of (deck.inklings ?? []).entries())
    if (typeof card !== "string" || !card.includes("@S"))
      problems.push(`inklings[${i}]: must be a string mentioning @S`);
  for (const [i, s] of (deck.spectrums ?? []).entries())
    if (!Array.isArray(s) || s.length !== 2 || s.some((e) => typeof e !== "string" || !e.trim()))
      problems.push(`spectrums[${i}]: must be [left, right] labels`);
  for (const [i, lead] of (deck.fourLeads ?? []).entries())
    if (typeof lead !== "string" || !lead.trim())
      problems.push(`fourLeads[${i}]: must be a non-empty string`);
  /* Duet answers: five letters a–z, no repeats. The shared guess dictionary
     still applies, plus these — so a deck word outside it is still guessable. */
  const seen = new Set();
  for (const [i, w] of (deck.duetAnswers ?? []).entries()) {
    const word = typeof w === "string" ? w.trim().toLowerCase() : "";
    if (!/^[a-z]{5}$/.test(word))
      problems.push(`duetAnswers[${i}]: must be five letters a–z`);
    else if (seen.has(word)) problems.push(`duetAnswers[${i}]: "${word}" repeats`);
    seen.add(word);
  }
  return problems;
}

/* ---------------- share cards ----------------
 * Spoiler-free result grids in the emoji language group chats already read
 * fluently — recognition does the explaining, the grid poses the riddle
 * without spoiling it, and "together" is the one brag a solo puzzle can't
 * make. The URL rides along so the brag carries its own door in. */
/* Hearts, not squares. The square grids belong to other people's games,
   and this is the one for two — the shape should say so at a glance. */
const DUET_EMOJI = { g: "💚", y: "💛", x: "🖤" };

export function duetShareCard(scores, streak, url) {
  const grid = scores
    .map((row) => row.map((v) => DUET_EMOJI[v] ?? "🖤").join(""))
    .join("\n");
  const streakBit = streak > 1 ? ` · streak ${streak}` : "";
  return `Couplet Duet — got it in ${scores.length}, together${streakBit} ♥\n${grid}\n${url}`;
}

const TANGLE_EMOJI = ["💛", "💚", "💙", "💜"];

export function tangleShareCard(foundGroups, mistakes, puzzleNo, url) {
  const rows = foundGroups.map((g) => (TANGLE_EMOJI[g] ?? "💜").repeat(4)).join("\n");
  const miss =
    mistakes === 0 ? "not a single miss" : `${mistakes} miss${mistakes > 1 ? "es" : ""}`;
  return `Couplet Tangle #${puzzleNo} — untangled together, ${miss} ♥\n${rows}\n${url}`;
}

/* ---------------- names & narration ---------------- */
/* Names arrive from the other phone through shared state, so they are input:
   strings only, no longer than the join screen allows. */
export const NAME_MAX = 14;
export const tidyName = (n) =>
  (typeof n === "string" ? n.trim().slice(0, NAME_MAX) : "") || null;

/* what a screen reader says for a scored Duet row */
export const SCORE_WORD = { g: "correct", y: "in the word", x: "not in the word" };
export const describeGuess = (w, score, by) =>
  `${by} guessed ${w.toUpperCase()}: ` +
  [...w].map((ch, i) => `${ch.toUpperCase()} ${SCORE_WORD[score[i]]}`).join(", ");

/* "last here 3 h ago" — coarse on purpose; a parlor is not a presence app */
export function relativeAgo(iso, nowMs = Date.now()) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const s = Math.max(0, Math.round((nowMs - t) / 1000));
  if (s < 90) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d < 14) return d === 1 ? "yesterday" : `${d} days ago`;
  return new Date(t).toLocaleDateString([], { month: "short", day: "numeric" });
}

/* the other two games get brag cards too — same shape, same door */
export function inkShareCard(hits, total, url) {
  const row = "💛".repeat(hits) + "🖤".repeat(Math.max(0, total - hits));
  const line =
    hits === total
      ? "we know each other, apparently"
      : hits * 2 >= total
        ? "getting there, together"
        : "more research required";
  return `Couplet Inklings — ${hits} of ${total} guessed right, ${line} ♥\n${row}\n${url}`;
}

export function attuneShareCard(total, max, verdict, url) {
  const lit = Math.round((7 * total) / max);
  const dial = "💚".repeat(lit) + "🖤".repeat(7 - lit);
  return `Couplet Attune — ${total}/${max} in tune, ${verdict} ♥\n${dial}\n${url}`;
}

/* ---------------- the book of words ----------------
 * Every finished Duet, newest first, so the parlor remembers what it has
 * guessed together. Capped, because the list lives inside the room doc and
 * the room doc has a size limit. */
export const DUET_LOG_CAP = 200;
export function appendDuetLog(log, entry, cap = DUET_LOG_CAP) {
  const prev = Array.isArray(log) ? log : [];
  return [entry, ...prev].slice(0, cap);
}

/* ---------------- the parlor, in review ----------------
 * Everything the two of them have built up, counted. This is the part of a
 * parlor nobody else can copy, so it gets a card of its own. */
export function longestRitualStreak(rows) {
  const m = ritualMap(rows);
  const days = Object.keys(m).filter((d) => m[d].A && m[d].B).sort();
  let best = 0, run = 0, prev = null;
  for (const d of days) {
    run = prev && prevDay(d) === prev ? run + 1 : 1;
    best = Math.max(best, run);
    prev = d;
  }
  return best;
}

const pct = (num, den) => (den > 0 ? Math.round((100 * num) / den) : null);

export function parlorReview({ ritual = [], inklings = [], notes = [], state = {}, today }) {
  const m = ritualMap(ritual);
  const nights = Object.keys(m).filter((d) => m[d].A && m[d].B);
  const log = Array.isArray(state.duetLog) ? state.duetLog : [];
  const wins = log.filter((e) => e.won);
  const resolved = inklings.filter((r) => r.match === true || r.match === false);
  const stats = state.stats ?? {};
  const firstDay =
    [
      ...Object.keys(m),
      ...inklings.map((r) => r.day),
      ...notes.map((n) => String(n.at ?? "").slice(0, 10)),
      ...log.map((e) => e.d),
    ]
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
      .sort()[0] ?? today;
  return {
    since: firstDay,
    nights: nights.length,
    thingsWritten: ritual.length * 4,
    longestStreak: longestRitualStreak(ritual),
    wordsGot: wins.length,
    wordsPlayed: log.length,
    bestGuess: wins.length ? Math.min(...wins.map((e) => Number(e.n) || 6)) : null,
    tangles: Number(stats.tangleWins) || 0,
    tanglesPerfect: Number(stats.tanglePerfect) || 0,
    inTune: pct(Number(stats.attunePoints) || 0, 4 * (Number(stats.attuneRounds) || 0)),
    known: pct(resolved.filter((r) => r.match).length, resolved.length),
    cards: resolved.length,
    notes: notes.length,
  };
}

export function reviewShareCard(r, names, url) {
  const who = names?.A && names?.B ? `${names.A} & ${names.B}` : "the two of us";
  const bits = [];
  if (r.nights) bits.push(`${r.nights} night${r.nights === 1 ? "" : "s"} of four things`);
  if (r.longestStreak > 1) bits.push(`a ${r.longestStreak}-night streak`);
  if (r.wordsGot) bits.push(`${r.wordsGot} word${r.wordsGot === 1 ? "" : "s"} got together`);
  if (r.tangles) bits.push(`${r.tangles} tangle${r.tangles === 1 ? "" : "s"} untangled`);
  if (r.known != null) bits.push(`${r.known}% known`);
  const line = bits.length ? bits.join(" · ") : "a parlor, just opened";
  return `Couplet — ${who}, since ${r.since} ♥\n${line}\n${url}`;
}

/* the book of nights as plain text — the keepsake half of an export */
export function bookOfNightsText(rows, names) {
  const m = ritualMap(rows);
  const name = (s) => names?.[s] ?? (s === "A" ? "A" : "B");
  const out = ["THE BOOK OF NIGHTS", ""];
  for (const d of Object.keys(m).sort()) {
    out.push(d);
    for (const s of ["A", "B"]) {
      const r = m[d][s];
      if (!r) continue;
      out.push(`  ${name(s)}`);
      for (const it of r.items ?? []) out.push(`    · ${it}`);
    }
    out.push("");
  }
  return out.join("\n");
}

/* The offline queue (see rpc/flushQueue in app.js). A flush awaits each
   saved write in turn, and a write that fails meanwhile is appended to the
   same queue, so settling removes only what went through — never whatever
   arrived while the flush was busy. Items saved before ids existed are keyed
   by when, what and with which arguments. */
export const QUEUE_MAX = 50;
export const queueKey = (i) => i.id ?? `${i.at}|${i.fn}|${JSON.stringify(i.args)}`;
export const enqueue = (q, item) => [...q, item].slice(-QUEUE_MAX);
export const QUEUE_KEY = "couplet_queue";

// The storage getter is lazy: private-mode browsers can throw on access to
// localStorage itself. Online saves should never depend on phone storage.
export async function persistRpc(send, fn, args, getStorage, onNetworkError) {
  try {
    const { error } = await send(fn, args);
    if (error) throw error;
    return "synced";
  } catch (error) {
    onNetworkError(error);
  }
  if (getStorage) {
    try {
      const storage = getStorage();
      const pending = JSON.parse(storage.getItem(QUEUE_KEY) ?? "[]");
      if (!Array.isArray(pending) || pending.length >= QUEUE_MAX) return "unsaved";
      const id = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
      storage.setItem(QUEUE_KEY, JSON.stringify(enqueue(pending, { id, fn, args, at: Date.now() })));
      return "queued";
    } catch {
      // Keep the editor available when the queue cannot be read or written.
    }
  }
  return "unsaved";
}

export function settleQueue(current, succeededKeys) {
  const done = new Set(succeededKeys);
  return current.filter((i) => !done.has(queueKey(i)));
}

/* The server refuses a keepsake longer than this (set_keepsake in
   supabase/setup.sql), so the app checks the same number before uploading. */
export const KEEPSAKE_MAX = 1200000;

/* A fresh parlor code. 31 symbols with no look-alikes (no I, L, O, 0, 1).
   Bytes of 248 (31 × 8) and up are thrown away and redrawn, because
   `byte % 31` on them would make the first eight symbols more likely. */
export function randomRoom(rng = (n) => crypto.getRandomValues(new Uint8Array(n))) {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  let code = "";
  while (code.length < 8)
    for (const b of rng(8 - code.length))
      if (b < 248 && code.length < 8) code += alphabet[b % 31];
  return code;
}

/* Run an async task one at a time (flushQueue in app.js). A call while it
   runs doesn't start a second copy, which would replay the same queued
   writes twice; it shares the running promise and books one more run for
   when this one settles, so work that arrived meanwhile isn't left waiting
   for the next trigger. */
export function serialRunner(task) {
  let running = null;
  let again = false;
  return function run() {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => task())().finally(() => {
      running = null;
      if (again) {
        again = false;
        run().catch(() => {});
      }
    });
    return running;
  };
}
