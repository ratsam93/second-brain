// Answers list and count questions from the database alone: complete, with the total, and without a model.
// When the words are not understood for sure, it steps aside and the model answers.

import * as graph from "./graph.js";
import { NONE, STOP, wordsOf } from "./ask.js";

const FILLER = new Set(`all every each total number count full complete entire names name list lists from items notes entries give get see display
  please now there can could you want one ones only also added sent wale vale sab sabhi saare sare saari sari kul poori
  puri sirf aur hua hui kiya kiye maine de do dedo सभी सब सारे सारी पूरी कुल लिस्ट सेव वाले सिर्फ और किया किए मैंने दो`.split(/\s+/));
const COUNT = "how many|kitn[ei]|कितन[ेी]";
const ALL = new RegExp(` (?:${COUNT}|count|number of|total|all|every|list|entire|full|complete|sab|sabhi|saa?r[ei]|poori|puri|kul|सभी|सब|सार[ेी]|पूरी|कुल|लिस्ट) `);
// Changes, exceptions and reasons need more than a filter.
const NOT = / (?:not|no|without|except|excluding|but|old|older|before|earlier|previous|previously|drop|dropped|remove|removed|replaced?|changed?|history|why|when|who|compare|pehle|purane|purani|hataya|hataye|nahi|bina|kyun|kyu|kab|पहले|पुराने|पुरानी|हटाया|हटाए|नहीं|बिना|क्यों|कब) /;

// What kind of note is meant, and the word that such a place has to mention.
const KINDS = [
  [/places?|spots?|jagah(?:e|en|ein)?|जगह(?:ें|े|ों)?/, "place"],
  [/restaurants?|रेस्टोरेंट/, "place", "restaurant"], [/cafes?|कैफे/, "place", "cafe"],
  [/shops?|dukaa?n(?:e|en|ein)?|दुकान(?:ें|े|ों)?/, "place", "shop"], [/hotels?|होटल/, "place", "hotel"],
  [/dhabas?|ढाबे/, "place", "dhaba"], [/baker(?:y|ies)/, "place", "bakery"],
  [/compan(?:y|ies)|kampani(?:ya|yan)?|कंपनी|कंपनिय(?:ाँ|ां)/, "company"], [/lessons?|learnings?/, "learning"],
  [/notes?|things?|items?|cheez(?:e|en|ein)|चीज़?ें/, ""],
].map(([words, type, word]) => [new RegExp(` (${words.source})(?= )`), type, word]);
const LABELS = { place: "Places", company: "Companies", learning: "Lessons" };

const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";

const iso = (date) => date.toISOString().slice(0, 10);

// The first period in the text, as [its words, first day, last day].
function period(text, today) {
  const [y, m, d] = today.split("-").map(Number);
  const day = (year, month, date) => iso(new Date(Date.UTC(year, month - 1, date)));
  const monday = d - (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
  const month = (name, year) => {
    const n = MONTHS.indexOf(name.slice(0, 3)) + 1;
    return [Number(year) || (n > m ? y - 1 : y), n];
  };
  const kinds = [
    [/ (?:today|aaj|आज)(?= )/, () => [today, today]],
    [/ (?:yesterday|kal|कल)(?= )/, () => [day(y, m, d - 1), day(y, m, d - 1)]],
    [/ (?:in )?(?:the )?(?:last|past|pichle|पिछले) (\d{1,3}) (?:days|din|दिन(?:ों)?)(?= )/, (g) => [day(y, m, d - g[1] + 1), today]],
    [/ (?:this week|is hafte|इस हफ्ते)(?= )/, () => [day(y, m, monday), today]],
    [/ (?:last week|pichle hafte|पिछले हफ्ते)(?= )/, () => [day(y, m, monday - 7), day(y, m, monday - 1)]],
    [/ (?:this month|is mahine|इस महीने)(?= )/, () => [day(y, m, 1), today]],
    [/ (?:last month|pichle mahine|पिछले महीने)(?= )/, () => [day(y, m - 1, 1), day(y, m, 0)]],
    [new RegExp(` since ${MONTH}(?: (20\\d\\d))?(?= )`), (g) => [day(...month(g[1], g[2]), 1), ""]],
    [new RegExp(` (?:in|from|during) ${MONTH}(?: (20\\d\\d))?(?= )`), (g) => {
      const [year, n] = month(g[1], g[2]);
      return [day(year, n, 1), day(year, n + 1, 0)];
    }],
    [/ (?:in|from|during) (20\d\d)(?= )/, (g) => [`${g[1]}-01-01`, `${g[1]}-12-31`]],
  ];
  for (const [words, days] of kinds) {
    const found = text.match(words);
    if (found) return [found[0], ...days(found)];
  }
  return null;
}

const stem = (word) => (word.length > 3 ? word.replace(/s$/, "") : word);
// Of all names that occur in the text, the longest. said: as it is written there.
function longest(text, options) {
  const words = text.trim().split(" "), stems = ` ${words.map(stem).join(" ")} `;
  let best;
  for (const option of options) {
    const name = option.word.split(" ").map(stem);
    const at = stems.indexOf(` ${name.join(" ")} `);
    if (at < 0) continue;
    const start = stems.slice(0, at + 1).split(" ").length - 2;
    const said = ` ${words.slice(start, start + name.length).join(" ")}`;
    if (!best || said.length > best.said.length) best = { ...option, said };
  }
  return best;
}

async function known(db, user) {
  const [lists, cities] = await db.batch([
    db.prepare(`SELECT t.key, t.name, n.key AS word FROM topics t JOIN names n ON n.topic_id = t.id
      WHERE t.user_id = ? AND ${graph.IS_LIST}`).bind(user),
    // A city's other names, such as जयपुर, are those of its topic.
    db.prepare(`SELECT c.city, n.key AS word FROM (SELECT DISTINCT city FROM notes WHERE user_id = ?1 AND city <> '') c
      LEFT JOIN topics t ON t.user_id = ?1 AND t.key = lower(c.city) LEFT JOIN names n ON n.topic_id = t.id`).bind(user),
  ]);
  return { lists: lists.results.filter((l) => l.word),
    cities: cities.results.flatMap((c) => [{ city: c.city, word: wordsOf(c.city).join(" ") }, ...(c.word ? [c] : [])])
      .filter((c) => c.word) };
}

// -> {filter, all}. filter: what to list, or null. all: it asks for several things, so a cut has to be said.
export function read(question, { lists, cities }, today, previous) {
  let text = ` ${wordsOf(question).join(" ")} `;
  const cut = (said, mark = " ") => { text = text.replace(`${said} `, mark); };
  if (NOT.test(text)) return { filter: null, all: false };
  const every = ALL.test(text);
  // "And cafes?" after "all places in Jaipur" still means Jaipur.
  const before = previous?.filter ?? {};
  const filter = { list: "", name: "", type: "", city: "", diet: "", from: "", to: "", words: [] };

  const list = longest(text, lists);
  if (list) {
    Object.assign(filter, { list: list.key, name: list.name });
    cut(list.said, " § ");
  }
  const when = period(text, today);
  if (when) {
    [, filter.from, filter.to] = when;
    cut(when[0]);
  } else {
    Object.assign(filter, { from: before.from ?? "", to: before.to ?? "" });
  }
  const place = longest(text, cities);
  if (place) {
    filter.city = place.city;
    cut(place.said);
    if (longest(text, cities)) return { filter: null, all: true };
  } else {
    filter.city = before.city ?? "";
  }
  const meat = text.match(/ (?:non ?veg|non vegetarian|नॉन ?वेज|मांसाहारी)(?= )/)?.[0];
  if (meat) cut(meat);
  const veg = text.match(/ (?:veg|vegetarian|वेज|शाकाहारी)(?= )/)?.[0];
  if (veg) cut(veg);
  if (Boolean(meat) !== Boolean(veg)) filter.diet = veg ? "veg" : "non-veg";
  if (!meat && !veg) filter.diet = before.diet ?? "";

  let several = Boolean(list);
  if (!list) {
    const kind = KINDS.map(([words, type, word]) => ({ said: text.match(words)?.[0], type, word })).find((k) => k.said);
    if (kind) {
      filter.type = kind.type;
      if (["company", "learning"].includes(kind.type) && !meat && !veg) filter.diet = ""; // only places have food
      if (kind.word) filter.words.push(kind.word);
      cut(kind.said, " § ");
      several = every || /s$|[^\x00-\x7f]$/.test(kind.said) || /jagah|duka|cheez|kampani/.test(kind.said);
    }
  }
  const rest = () => text.split(" ").filter((w) => w && w !== "§" && !STOP.has(w) && !FILLER.has(w));
  if (!text.includes("§")) {
    // "Websites" alone means "Marketing websites" if that is the only list of websites.
    const heads = [...new Map(lists.map((l) => [l.key, l])).values()].flatMap((l) => {
      const words = wordsOf(l.name).map(stem);
      const said = rest().find((w) => stem(w) === words.at(-1) && (every || stem(w) !== w));
      return said ? [{ ...l, said, words }] : [];
    });
    if (heads.length > 1) return { filter: null, all: true };
    if (heads.length) {
      Object.assign(filter, { list: heads[0].key, name: heads[0].name });
      cut(` ${heads[0].said}`, " § ");
      text = text.split(" ").filter((w) => !heads[0].words.includes(stem(w))).join(" ");
      several = true;
    } else if (when && / (?:saved?|added|sent|सेव) /.test(text)) {
      several = true; // "What did I save last week?"
      text += "§ ";
    }
  }
  const words = rest();
  if (!text.includes("§")) {
    // "Only veg ones?" or "How many?" after a list narrows down that list.
    const { city, diet, from, to } = filter;
    if (previous?.filter && !words.length && (every || when || place || meat || veg)) {
      return { filter: { ...before, city, diet, from, to }, all: true };
    }
    if (/ lists /.test(text) && !words.length) return { filter: null, all: true, names: true };
    return { filter: null, all: every };
  }
  // "How many customers do companies have" counts customers, not companies.
  const between = text.match(new RegExp(` (?:${COUNT}) ([^§]*)§`))?.[1] ?? "";
  if (/(?:^| )(?:do|does|did|are|is|has|have|in|at|from|hai|hain) /.test(between)) return { filter: null, all: false };
  if (!several || (words.length && !every) || words.length > 3) return { filter: null, all: several };
  filter.words.push(...words);
  return { filter, all: true };
}

function heading({ name, type, city, diet, from, to, words }) {
  const limits = [city, diet, words.length && `mentions ${words.join(", ")}`,
    from && (from === to ? `saved ${from}` : to ? `saved ${from} to ${to}` : `saved since ${from}`)].filter(Boolean);
  return (name || LABELS[type] || "Saved notes") + (limits.length ? ` (${limits.join(", ")})` : "");
}

// What a list leaves out although it may belong there.
async function leftOut(db, user, filter, total) {
  const count = async (change) => (await graph.listMatches(db, user, { ...filter, ...change, offset: 0, limit: 1 })).total;
  const without = filter.words.length ? await count({ words: [] }) - total : 0;
  const unsure = filter.city || filter.diet ? await count({ unsure: true }) : 0;
  return (without > 0 ? `\n\nNot counted, because they do not mention ${filter.words.join(", ")}: ${without}.` : "")
    + (unsure ? `\n\nNot counted, because the ${[filter.city && "city", filter.diet && "food"].filter(Boolean).join(" or ")
    } is not known: ${unsure}.` : "");
}

// One page. more: where the next one starts, or 0.
export async function page(db, user, filter, offset, limit, room) {
  const { total, rows } = await graph.listMatches(db, user, { ...filter, offset, limit });
  if (!total) return { total };
  const lines = [];
  let length = 0;
  for (const [i, r] of rows.entries()) {
    const line = [`${offset + i + 1}. ${r.title}`, !filter.city && r.city, (r.since || r.saved || "").slice(0, 10), r.url,
      r.type === "unread" && "saved, not read"]
      .filter(Boolean).join(" | ");
    if (lines.length && (length += line.length + 1) > room) break;
    lines.push(line);
  }
  const end = offset + lines.length;
  const cut = lines.length < total ? `, showing ${offset ? `${offset + 1} to ${end}` : end} of ${total}` : "";
  const text = `${heading(filter)}: ${total}${cut}\n${lines.join("\n")}${offset ? "" : await leftOut(db, user, filter, total)}`;
  const notes = [...new Set(rows.slice(0, lines.length).map((r) => r.path).filter(Boolean))];
  return { text, total, filter, notes, found: notes, more: lines.length && end < total ? end : 0 };
}

// -> {all} when the model has to answer.
export async function listAnswer(db, user, question, today, previous, limit, room) {
  const { filter, all, names } = read(question, await known(db, user), today, previous);
  if (names) {
    const lists = await graph.allLists(db, user);
    if (!lists.length) return { all };
    return { text: `Your lists: ${lists.length}\n${lists.map((l) => `- ${l.name}: ${l.count}`).join("\n")}`,
      notes: [], found: [], more: 0 };
  }
  if (!filter) return { all };
  const found = await page(db, user, filter, 0, limit, room);
  if (found.total) return found;
  // With words of its own the search may still find something close.
  if (filter.words.length) return { all };
  const { name, type, ...limits } = filter;
  const about = heading({ ...limits, name: name || LABELS[type] });
  return { text: `${NONE}: ${about}.${await leftOut(db, user, filter, 0)}`, notes: [], found: [], filter, more: 0 };
}
