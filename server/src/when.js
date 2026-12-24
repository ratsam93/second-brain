// "Remind me to call Raj on Friday at 5": finds the time in the words and what is left without it.
// No network, no storage and no AI. English, Hindi and Hinglish.

const setOf = (pairs) => new Map(Object.entries(pairs).flatMap(([value, words]) => words.split(" ").map((w) => [w.normalize("NFC"), Number(value)])));
const NUMBERS = setOf({ 1: "a an one ek एक", 2: "two do दो", 3: "three teen तीन", 4: "four char chaar चार", 5: "five paanch panch पांच पाँच",
  6: "six chhe che छह छः", 7: "seven saat सात", 8: "eight aath आठ", 9: "nine nau नौ", 10: "ten das दस", 11: "eleven gyarah ग्यारह",
  12: "twelve barah बारह", 15: "fifteen pandrah पंद्रह", 20: "twenty bees बीस", 30: "thirty tees तीस", 14: "fourteen", 16: "sixteen",
  17: "seventeen", 18: "eighteen", 19: "nineteen", 40: "forty fourty chalis चालीस", 45: "paintalis पैंतालीस", 50: "fifty pachas पचास", 60: "sixty", 90: "ninety", 0.5: "half aadhe aadha आधे आधा" });
const WEEKDAYS = setOf({ 0: "sunday sundays sun ravivar raviwar itvar itwar रविवार इतवार", 1: "monday mondays mon somvar somwar सोमवार",
  2: "tuesday tuesdays tue tues mangalvar mangalwar मंगलवार", 3: "wednesday wednesdays wed budhvar budhwar बुधवार",
  4: "thursday thursdays thu thurs guruvar guruwar brihaspativar veervar गुरुवार गुरूवार", 5: "friday fridays fri shukravar shukrawar शुक्रवार",
  6: "saturday saturdays sat shanivar shaniwar शनिवार" });
const MONTHS = setOf({ 1: "jan january जनवरी", 2: "feb february फरवरी", 3: "mar march मार्च", 4: "apr april अप्रैल", 5: "may मई", 6: "jun june जून",
  7: "jul july जुलाई", 8: "aug august अगस्त", 9: "sep sept september सितंबर", 10: "oct october अक्टूबर", 11: "nov november नवंबर", 12: "dec december दिसंबर" });
const PARTS = setOf({ 9: "morning subah savere सुबह सवेरे", 14: "afternoon dopahar दोपहर", 18: "evening shaam sham शाम", 21: "night raat रात" });
export const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const any = (map, not = []) => [...map.keys()].filter((w) => !not.includes(w)).sort((a, b) => b.length - a.length).join("|");
const TENS = "(?:twenty|thirty|fou?rty|fifty)[\\s-]+(?:one|two|three|four|five|six|seven|eight|nine)";
const N = `(?:\\d{1,3}|${TENS}|${any(NUMBERS)})`;
const number = (word) => (/^\d/.test(word) ? Number(word) : NUMBERS.get(word.toLowerCase()) ?? word.toLowerCase().split(/[\s-]+/).reduce((sum, w) => sum + NUMBERS.get(w), 0));
const ORDINALS = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth", "thirteenth", "fourteenth",
  "fifteenth", "sixteenth", "seventeenth", "eighteenth", "nineteenth", "twentieth"];
const SPOKEN = `(?:(?:twenty|thirty)[\\s-]+(?:${ORDINALS.slice(0, 9).join("|")})|thirtieth|${ORDINALS.join("|")})`;
const D = `(\\d{1,2}(?:st|nd|rd|th)?|${SPOKEN})`;
function dayOf(word) {
  const all = word.toLowerCase().split(/[\s-]+/), last = ORDINALS.indexOf(all.at(-1)) + 1;
  return /^\d/.test(word) ? parseInt(word, 10) : all[0] === "thirtieth" ? 30 : all.length > 1 ? NUMBERS.get(all[0]) + last : last;
}
const SHORT = ["sun", "mon", "wed", "sat"]; // words of their own, so only after "on" and the like
const DAY = `(?:${any(WEEKDAYS, SHORT)})`, MONTH = `(?:${any(MONTHS)})`, HINDI_DAY = "[a-z]*va?r|[a-z]*war|[^a-z\\s]+";
const AT = "(?:(?:at|by|around|before)\\s+(?:about\\s+|around\\s+)?|@\\s*)", HALF = "(a\\.?\\s?m\\.?|p\\.?\\s?m\\.?)";
const MINS = `(?:${TENS}|ten|fifteen|twenty|thirty|fou?rty|fifty)`;
const KO = "(?:\\s+(?:ko|को))?";
const HOUR = "(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)";
const ENDS = "(?![\\p{L}\\p{M}\\p{N}])(?!['’]s)";

const UNITS = [[/^(m(?!on|ah)|मिनट)/, "minutes", 1], [/^(h(?!aft)|ghant|घंट|घण्ट)/, "minutes", 60], [/^(day|din|दिन)/, "days", 1], [/^(week|haft|हफ्|हफ़्|सप्ताह)/, "days", 7],
  [/^(month|mahin|महीन)/, "months", 1], [/^(year|saal|साल)/, "months", 12]];
const UNIT = "(minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?|ghant[ea]|din|haft[ea]|mahin[ea]|saal|मिनट|घंटे|घंटा|घण्टे|दिन|हफ्ते|हफ्ता|हफ़्ते|महीने|महीना|साल)";
// "2 hours 30 minutes", "two and a half hours", "saadhe teen ghante".
const TIMED = `(?:${UNIT.slice(1, -1)}|[hm](?![a-z]))`, ODD = "(?:saa?dh?e|sa[vw]a|paune|साढ़े|सवा|पौने|dedh|dhai|डेढ़|ढाई)";
const LONG = `(?:(?:${ODD}\\s+)?(?:(?:a\\s+)?couple\\s+of|\\d{1,2}\\.\\d|\\d{1,2}:\\d{2}(?=\\s*(?:h|ghant|घंट))|${N})(?:\\s+and\\s+a\\s+half)?(?:\\s+an?(?=\\s))?\\s*${TIMED}|${ODD}\\s+${TIMED})`;
const SPAN = `${LONG}(?:\\s*(?:,|and|aur|और)?\\s*${N}\\s*${TIMED}|\\s+and\\s+(?:a\\s+)?half)?`;
const PART = new RegExp(`(?:(${ODD})\\s+)?(?:((?:a\\s+)?couple\\s+of|\\d{1,2}\\.\\d|\\d{1,2}:\\d{2}|${N})(\\s+and\\s+a\\s+half)?(?:\\s+an?(?=\\s))?)?\\s*(${TIMED})(\\s+and\\s+(?:a\\s+)?half)?`, "giu");
function span(text) {
  let minutes = 0, days = 0, months = 0;
  for (const [, odd = "", n, half, unit, more] of text.matchAll(PART)) {
    const [, kind, times] = UNITS.find(([is]) => is.test(unit.toLowerCase()));
    let amount = /couple/i.test(n ?? "") ? 2 : /:/.test(n ?? "") ? parseInt(n, 10) + Number(n.split(":")[1]) / 60 : n ? number(n) : 1;
    amount = /^(?:ded|डे)/i.test(odd) ? 1.5 : /^(?:dha|ढ)/i.test(odd) ? 2.5 : amount + (half || more ? 0.5 : 0)
      + (/^(?:sa+d|सा)/i.test(odd) ? 0.5 : /^(?:sa|स)/i.test(odd) ? 0.25 : /^(?:pa|पौ)/i.test(odd) ? -0.25 : 0);
    if (kind === "minutes") minutes += amount * times; else if (kind === "days") days += amount * times; else months += amount * times;
  }
  if (months) return { day: { months: Math.max(1, Math.round(months)) } };
  return minutes || days % 1 ? { after: Math.round(minutes + days * 1440) } : { day: { days } };
}
// "15 minutes before": what to take off a time. After it: less than nothing.
const off = (text, sign = 1) => { const { after, day } = span(text); return day?.months ? null : { less: { minutes: sign * (after ?? 0), days: sign * (day?.days ?? 0) } }; };
const clock = (h, m = 0, half = "") => {
  const hour = Number(number(String(h))), minutes = Number(m) || 0;
  if (hour > 23 || minutes > 59 || (half && (hour > 12 || !hour))) return null;
  if (half) return { clock: { h: (hour % 12) + (/^p/i.test(half) ? 12 : 0), m: minutes, sure: true } };
  return { clock: { h: hour, m: minutes, sure: hour > 12 || !hour || /^0\d/.test(String(h)) } };
};
const minutesBefore = (h, minutes, half) => {
  const full = clock(h, 0, half)?.clock;
  if (!full) return null;
  if (full.sure) { const at = (full.h * 60 - minutes + 1440) % 1440; return { clock: { h: Math.floor(at / 60), m: at % 60, sure: true } }; }
  return clock(full.h === 1 ? 12 : full.h - 1, 60 - minutes);
};
const date = (d, month, year) => {
  const y = year && Number(year) + (Number(year) < 100 ? 2000 : 0), m = Number(month), day = Number(d);
  return m >= 1 && m <= 12 && day >= 1 && day <= new Date(Date.UTC(y || 2028, m, 0)).getUTCDate() ? { day: { d: day, m, ...(y && { y }) } } : null;
};
const weekday = (word) => WEEKDAYS.get(word.toLowerCase());
const yearly = (d, m) => { const found = date(d, MONTHS.get(m.toLowerCase()))?.day; return found && { repeat: { year: `${found.m}-${found.d}` } }; };
const ALL = [0, 1, 2, 3, 4, 5, 6];

const COUNTED = `(?:${UNIT}|people|persons|rs|rupees|euros?|dollars?|pounds?|bucks|cents|degrees?|percent|kmp?h?|kg|€|\\$|₹|£|°)`;
const GOES_ON = /^\s*(?:$|[.,!?;:)\n–-]|(?:to|that|for|about|of|on|and|or|so|then|in|by|at|with|from|near|outside|inside|before|after|because|if|when|via|regarding|please|pls|plz|ok|okay|thanks|thank|today|tonight|tomorrow|this|next|every|each|daily|weekly|monthly|ist|ko|ke|ki|aur|yaad|remind|mujhe|की|को|के|और|याद)(?![\p{L}\p{M}]))/iu;

// Each finds one piece of a time. `bare`: counts only next to another piece, at the very end too if it is "end", at the start too if it is "start".
// "weak": not after a day that was said before the task. `loose`: only at the start or next to another piece.
const PIECES = [
  // Again and again
  [`every\\s+(?:single\\s+)?day|each\\s+day|everyday|har\\s+(?:roz|din)|हर\\s+(?:रोज़?|दिन)`, () => ({ repeat: { days: ALL } })],
  [`daily|roz(?:ana|ana)?|रोज़ाना|रोजाना|रोज़?`, () => ({ repeat: { days: ALL } }), "end"],
  [`(?:every|each|on)\\s+(?:weekdays?|working\\s+days?)|weekdays`, () => ({ repeat: { days: [1, 2, 3, 4, 5] } })],
  [`(?:every|each|har|हर)\\s+(${any(PARTS)})`, ([, p]) => ({ repeat: { days: ALL }, part: PARTS.get(p.toLowerCase()) })],
  [`(?:every|each|har|हर)\\s+((?:${any(WEEKDAYS)})(?:(?:\\s*,\\s*(?:and\\s+|aur\\s+)?|\\s+(?:and|aur|और|&)\\s+)(?:every\\s+)?(?:${any(WEEKDAYS)}))*)${KO}`,
    ([, all]) => ({ repeat: { days: [...new Set(all.split(/[\s,]+/).map(weekday).filter((d) => d !== undefined))].sort() } })],
  [`(?:on\\s+)?((?:sun|mon|tues|wednes|thurs|fri|satur)days(?:(?:\\s*,\\s*(?:and\\s+)?|\\s+(?:and|&)\\s+)(?:sun|mon|tues|wednes|thurs|fri|satur)days)*)`,
    ([, all]) => ({ repeat: { days: [...new Set(all.split(/[\s,]+/).map(weekday).filter((d) => d !== undefined))].sort() } })],
  [`(?:from\\s+)?(${any(WEEKDAYS)})\\s+(?:to|till|through|se|से)\\s+(${any(WEEKDAYS)})(?:\\s+(?:tak|तक))?`, ([, a, b]) => {
    const from = weekday(a), days = (weekday(b) - from + 7) % 7;
    return { repeat: { days: Array.from({ length: days + 1 }, (_, i) => (from + i) % 7).sort() } };
  }],
  [`(?:every|each|on|har|हर)\\s+weekends?|weekends`, () => ({ repeat: { days: [0, 6] } })],
  [`(?:on\\s+)?(?:the\\s+)?(?:every\\s+)?${D}\\s+(?:day\\s+)?(?:of\\s+)?(?:every|each)\\s+month`, ([, d]) => (dayOf(d) >= 1 && dayOf(d) <= 31 ? { repeat: { month: dayOf(d) } } : null)],
  [`(?:on\\s+)?(?:the\\s+)?last\\s+(?:day\\s+)?of\\s+(?:every|each)\\s+month`, () => ({ repeat: { month: 31 } })],
  [`(?:every|each)\\s+${D}\\s+(?:of\\s+)?(${MONTH})`, ([, d, m]) => yearly(dayOf(d), m)], [`(?:every|each)\\s+(${MONTH})\\s+(?:the\\s+)?${D}`, ([, m, d]) => yearly(dayOf(d), m)],
  [`every\\s+month|each\\s+month|har\\s+mahine|हर\\s+महीने`, () => ({ repeat: { month: 0 } })],
  [`every\\s+year|each\\s+year|har\\s+saal|हर\\s+साल`, () => ({ repeat: { year: "" } })],
  [`every\\s+week|each\\s+week|har\\s+hafte|हर\\s+हफ्ते`, () => ({ repeat: { days: [] } })],
  [`weekly`, () => ({ repeat: { days: [] } }), "end"], [`monthly`, () => ({ repeat: { month: 0 } }), "end"], [`yearly|annually`, () => ({ repeat: { year: "" } }), "end"],
  [`(?:every|each)\\s+(?:${N}|other|alternate|few|couple|${SPOKEN}|last)\\s+(?:of\\s+)?(?:${UNIT}|${any(WEEKDAYS)}|weekend)|(?:every|each)\\s+(?:hour|minute|half\\s+(?:an\\s+)?hour)|hourly|(?:har|हर)\\s+(?:ghante|घंटे|${N}\\s+${UNIT})(?:\\s+(?:mein|me|baad|ke\\s+baad|में|बाद|के\\s+बाद))?`,
    () => ({ cannot: "repeat" })],
  // After a while
  [`(?:in|after|within)\\s+(?:the\\s+next\\s+|about\\s+|around\\s+)?(${SPAN})(?:\\s+(?:from\\s+now|time))?`, ([, long]) => span(long)],
  [`(${SPAN})\\s+(?:from\\s+now|later|baad|ke\\s+baad|mein|me|बाद|के\\s+बाद|में)`, ([, long]) => span(long)],
  // Counted from another time
  [`(${SPAN})(?=\\s+(?:before|prior\\s+to)(?![\\p{L}]))`, ([, long]) => off(long)], [`(?:the\\s+)?day(?=\\s+before\\s)`, () => ({ less: { minutes: 0, days: 1 } })],
  [`(?:se\\s+|से\\s+)?(${SPAN})\\s+(?:se\\s+)?(?:pehle|pahle|पहले)`, ([, long]) => off(long)],
  [`(${SPAN})\\s+(?:from(?!\\s+now)|after)`, ([, long]) => off(long, -1)],
  // Days
  [`(?:the\\s+)?day\\s+after\\s+tomorrow|parson?|परसों`, () => ({ day: { days: 2 } })],
  [`tonight|tonite`, () => ({ day: { days: 0 }, part: 21 })],
  [`today|aaj|आज`, () => ({ day: { days: 0 } })],
  [`tomorrow|tomorow|tommorow|tommorrow|tmrw|tmr|tmw|kal|कल`, () => ({ day: { days: 1 } })],
  [`(?:on\\s+|this\\s+|coming\\s+|upcoming\\s+|by\\s+|(next\\s+|agle\\s+|अगले\\s+))(?:coming\\s+)?(${any(WEEKDAYS)})${KO}`, ([, next, d]) => ({ day: { weekday: weekday(d), next: Boolean(next) } })],
  [`(${DAY})${KO}`, ([, d]) => ({ day: { weekday: weekday(d) } })],
  [`(?:on\\s+)?(sat|mon|wed)`, ([, d]) => ({ day: { weekday: weekday(d) } }), "next"],
  [`(?:on\\s+)?(sun|tom|tomo|mangal|budh|shukra?)${KO}`, ([, d]) => ({ day: /^to/i.test(d) ? { days: 1 } : { weekday: { s: /^su/i.test(d) ? 0 : 5, m: 2, b: 3 }[d[0].toLowerCase()] } }), "start"],
  [`(?:on|by)\\s+(?:christmas|xmas|x-mas)(?:\\s+(eve)|\\s+day)?`, ([, eve]) => date(eve ? 24 : 25, 12)],
  [`(?:on|by)\\s+new\\s+year(?:['’]?s)?\\s+(?:(eve)|day)`, ([, eve]) => (eve ? date(31, 12) : date(1, 1))],
  [`(?:on\\s+|over\\s+|at\\s+)?(?:this\\s+|the\\s+)?weekend`, () => ({ day: { weekday: 6 } })],
  [`(?:next\\s+week|agle\\s+hafte|अगले\\s+हफ्ते)`, () => ({ day: { days: 7, loose: true } })],
  [`(?:next\\s+month|agle\\s+mahine|अगले\\s+महीने)`, () => ({ day: { months: 1, loose: true } })],
  [`(?:next\\s+year|agle\\s+saal|अगले\\s+साल)`, () => ({ day: { months: 12, loose: true } })],
  [`(?:on\\s+|by\\s+)?(\\d{4})-(\\d{1,2})-(\\d{1,2})`, ([, y, m, d]) => date(d, m, y)],
  [`(?:on\\s+|by\\s+)?(?:the\\s+)?${D}\\s+(?:of\\s+)?(${MONTH})\\.?(?:,?\\s+(20\\d\\d))?${KO}`, ([, d, m, y]) => date(dayOf(d), MONTHS.get(m.toLowerCase()), y)],
  [`(?:on\\s+|by\\s+)?(${MONTH})\\.?\\s+(?:the\\s+)?${D}(?!\\s*(?:[:.]\\d|[ap]\\.?m))(?:,?\\s+(20\\d\\d))?`, ([, m, d, y]) => date(dayOf(d), MONTHS.get(m.toLowerCase()), y)],
  // The day comes first, as in India. "12/25" can only be the other way round.
  [`(?:on\\s+|by\\s+)?(\\d{1,2})[/.-](\\d{1,2})[/.-](20\\d\\d|\\d\\d)`, ([, d, m, y]) => date(d, m, y) ?? date(m, d, y)],
  [`(?:on|by)\\s+(\\d{1,2})[/](\\d{1,2})`, ([, d, m]) => date(d, m) ?? date(m, d)], [`(?:on|by)\\s+(\\d{1,2})[.-](\\d{1,2})\\.?`, ([, d, m]) => date(d, m)],
  [`(?:on\\s+|by\\s+)?(?:the\\s+)?${D}\\s+(?:of\\s+)?next\\s+month`, ([, d]) => (dayOf(d) >= 1 && dayOf(d) <= 31 ? { day: { d: dayOf(d), ahead: 1 } } : null)],
  [`(?:on|by)\\s+(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)|the\\s+(\\d{1,2})(?:st|nd|rd|th)|(\\d{1,2})\\s+(?:tarikh|taareekh|तारीख)${KO}`,
    ([, a, b, c]) => { const d = Number(a ?? b ?? c); return d >= 1 && d <= 31 ? { day: { d } } : null; }],
  [`on\\s+the\\s+last\\s+day(?:\\s+of\\s+(?:the|this)\\s+month)?`, () => ({ day: { d: 31, last: true } })],
  [`(\\d{1,2})(?:st|nd|rd|th)|on\\s+the\\s+(\\d{1,2})`, ([, a, b]) => { const d = Number(a ?? b); return d >= 1 && d <= 31 ? { day: { d } } : null; }, "next"],
  // The time of the day
  [`${AT}?${HOUR}(?:\\s*[:.]\\s*(\\d{2})|\\s+([0-5]\\d|${MINS}))?\\s*${HALF}`, ([, h, m, word, half]) => clock(h, m ?? (word ? number(word) : 0), half)],
  [`${AT}(\\d{1,2}):(\\d{2})(?:\\s*(?:hrs?|hours|baje|बजे))?|(\\d{1,2}):(\\d{2})\\s*(?:hrs?|hours|baje|बजे)`, ([, h, m, h2, m2]) => clock(h ?? h2, m ?? m2)],
  [`(\\d{1,2}):(\\d{2})`, ([, h, m]) => clock(h, m), "weak"],
  [`${AT}?half\\s+past\\s+${HOUR}(?:\\s*${HALF})?`, ([, h, half]) => clock(h, 30, half)],
  [`${AT}?(?:a\\s+)?(quarter|${N})(?:\\s*(?:minutes?|mins?))?\\s+past\\s+${HOUR}(?:\\s*${HALF})?`, ([, n, h, half]) => clock(h, n.toLowerCase() === "quarter" ? 15 : number(n), half)],
  [`(?:${AT}(?:a\\s+)?(quarter|${N})(?:\\s*(?:minutes?|mins?))?|(?:a\\s+)?(quarter))\\s+to\\s+${HOUR}(?:\\s*${HALF})?`, ([, n, q, h, half]) => { const less = q || n.toLowerCase() === "quarter" ? 15 : number(n); return less % 5 ? null : minutesBefore(h, less, half); }],
  [`(?:dedh|डेढ़)\\s+(?:baje|बजे)`, () => clock(1, 30)], [`(?:dhai|ढाई)\\s+(?:baje|बजे)`, () => clock(2, 30)],
  [`(?:(saa?dh?e|साढ़े)|(sa[vw]a|सवा)|(paune|पौने))?\\s*(${N})\\s*(?:baje|bje|baj\\s+kar|बजे)(?:\\s+(?:tak|ke\\s+aas\\s*paas|तक))?`,
    ([, half, past, to, h]) => (to ? minutesBefore(h, 15) : clock(number(h), half ? 30 : past ? 15 : 0))],
  [`(?:at\\s+|by\\s+|around\\s+)?${HOUR}\\s+o['’]?\\s?clock`, ([, h]) => clock(h)],
  [`${AT}${HOUR}(?:\\.(\\d{2})|\\s+([0-5][05]|${MINS}))(?:\\s+sharp)?(?!\\s*(?:%|[/:.-]\\s*\\d|${COUNTED}(?![\\p{L}])))`, ([, h, m, word]) => clock(h, m ?? number(word))],
  // "At 5" alone. Before a word such as "houses" it may count something: "look at 5 houses".
  [`${AT}${HOUR}(?:\\s+sharp)?(?!\\s*(?:%|[/:.-]\\s*\\d|${COUNTED}(?![\\p{L}])))(?!\\s+[\\p{L}]+\\s+(?:street|st|road|rd|lane|avenue|nagar|marg|colony|sector|block|floor)(?![\\p{L}]))`,
    ([all, h], rest) => { const got = clock(h); return got && { ...got, loose: number(h) > 12 ? "sum" : !/sharp$/i.test(all) && !GOES_ON.test(rest) }; }],
  [`(?:at\\s+|by\\s+|around\\s+)?(?:noon|midday)`, () => clock(12, 0) && { clock: { h: 12, m: 0, sure: true } }],
  [`(?:at\\s+|by\\s+|around\\s+)?midnight`, () => ({ clock: { h: 24, m: 0, sure: true } })],
  [`(?:in\\s+the|this|at)\\s+(?:early\\s+|late\\s+)?(morning|afternoon|evening|night)`, ([, p]) => ({ part: PARTS.get(p.toLowerCase()) })],
  [`(${any(PARTS, ["morning", "afternoon", "evening", "night"])})(?:\\s+(?:ko|mein|me|को|में))?`, ([, p]) => ({ part: PARTS.get(p.toLowerCase()) })],
  [`(?:early\\s+|late\\s+)?(morning|afternoon|evening|night)`, ([, p]) => ({ part: PARTS.get(p.toLowerCase()) }), "next"],
].map(([words, read, bare]) => [new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?<!\\d[.:/-])(?:${words.normalize("NFC")})${ENDS}`, "giu"), read, bare]);

const BETWEEN = /^[\s,]*(?:(?:at|on|and|by|in|the|of|from|around|before|starting|ko|ke|ki|ka|se|को|के|की|का|से)[\s,]+)?$/iu;

// All pieces that stand next to each other: [{start, end, got, clash}].
function groups(text) {
  const all = [];
  PIECES.forEach(([pattern, read, bare], order) => {
    for (const m of text.matchAll(pattern)) {
      const got = read(m, text.slice(m.index + m[0].length)), before = text.slice(0, m.index);
      // "The 5 pm slot" is no time to be reminded at.
      if (!got || (got.clock && !/^(?:at|by|around|before|@)/i.test(m[0]) && /(?:^|\s)(?:the|my|our|his|her|their)\s+$/i.test(before))) continue;
      const { loose = "", ...rest } = got;
      if (loose === "sum" && before.trim()) continue; // "sell the shares at 20"
      all.push({ start: m.index, end: m.index + m[0].length, got: rest, bare, order, loose });
    }
  });
  // Of two that overlap the one that says more, and then the more special one.
  const kept = [];
  for (const one of all.sort((a, b) => (b.end - b.start) - (a.end - a.start) || a.order - b.order)) {
    if (!kept.some((k) => one.start < k.end && k.start < one.end)) kept.push(one);
  }
  const found = [];
  for (const one of kept.sort((a, b) => a.start - b.start)) {
    const last = found.at(-1);
    const near = Boolean(last) && BETWEEN.test(text.slice(last.end, one.start)), both = near && one.got.day && last.got.day;
    // "Monday 4 January": the date counts.
    if (both && last.got.day.weekday !== undefined && one.got.day.d) last.got = { ...last.got, day: one.got.day };
    if (both && one.got.day.weekday !== undefined && last.got.day.d) one.got = { ...one.got, day: last.got.day };
    const clash = near && clashes(last.got, one.got) && !(last.got.day === one.got.day && !clashes({ ...last.got, day: undefined }, one.got));
    if (clash) last.clash = true;
    if (near && !clash) {
      Object.assign(last, { end: one.end, got: { ...last.got, ...one.got }, bare: "", loose: "" });
    } else found.push({ ...one, clash });
  }
  const first = (g) => /^[\s,:]*$/.test(text.slice(0, g.start));
  return found.filter((g) => (!g.loose || first(g)) && (!g.bare || g.bare === "weak" || (g.bare === "end" && (first(g) || /^[\s.,!?]*$/.test(text.slice(g.end)))) || (g.bare === "start" && first(g))));
}

// "every week on Monday" and "tonight at 9" go together, "Friday" and "tomorrow" do not.
function clashes(a, b) {
  const both = (kind) => a[kind] !== undefined && b[kind] !== undefined;
  const mixed = (x, y) => x.after !== undefined && (y.day || y.clock || y.part || y.repeat || y.less);
  return both("day") || both("clock") || both("after") || both("repeat") || both("part") || both("less") || Boolean(mixed(a, b) || mixed(b, a));
}

/* The clock where the person lives */

const wall = new Map();
function partsAt(ms, zone) {
  if (!wall.has(zone)) {
    wall.set(zone, new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric",
      hour: "numeric", minute: "numeric" }));
  }
  const p = Object.fromEntries(wall.get(zone).formatToParts(new Date(ms)).map((x) => [x.type, Number(x.value)]));
  return { y: p.year, m: p.month, d: p.day, h: p.hour, mi: p.minute };
}
// Days and hours beyond the end of a month or a day count on.
export function instant(y, m, d, h, mi, zone) {
  const wanted = Date.UTC(y, m - 1, d, h, mi);
  const shift = (ms) => { const p = partsAt(ms, zone); return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi) - ms; };
  const guess = wanted - shift(wanted);
  return wanted - shift(guess);
}
const monthEnd = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/* From the pieces to a time */

const usual = (h) => (h === 12 ? 12 : h < 7 ? h + 12 : h); // "at 5" is in the afternoon, "at 9" in the morning
// The hour of a day, 24 and more for the night after it.
function hourOf({ h, sure }, part) {
  if (sure) return h;
  const twelve = h % 12;
  if (part === 9) return twelve;
  if (part === 14 || part === 18) return twelve + 12;
  if (part === 21) return twelve < 6 ? twelve + 24 : twelve + 12;
  return usual(h);
}

// Does this clock not belong to that part of the day?
function odd(clock, part) {
  const h = hourOf(clock, part) % 24;
  return part === 9 ? h < 6 || h > 12 : part === 14 ? h < 11 || h > 18 : part === 18 ? h < 15 : h < 18 && h > 4;
}

export function next(repeat, after, zone) {
  const [h, mi] = repeat.clock.split(":").map(Number), from = partsAt(after, zone);
  for (let i = 0; i < 400; i++) {
    const day = new Date(Date.UTC(from.y, from.m - 1, from.d + i)), y = day.getUTCFullYear(), m = day.getUTCMonth() + 1, d = day.getUTCDate();
    const month = (wanted) => d === Math.min(wanted, monthEnd(y, m));
    const fits = repeat.days ? repeat.days.includes(day.getUTCDay()) : repeat.month ? month(repeat.month)
      : m === Number(repeat.year.split("-")[0]) && month(Number(repeat.year.split("-")[1]));
    const at = fits && instant(y, m, d, h, mi, zone);
    if (at && at > after) return at;
  }
  return null;
}

const FIVE_YEARS = 5 * 366 * 24 * 3600_000;

// {at, repeat, guessed} or {passed: true}, {cannot}. guessed: no time of the day was given.
function resolve({ less, ...got }, now, zone) {
  if (less) {
    // "One hour before my flight at 9 pm". Without the time of the flight there is none.
    if (got.repeat || got.after !== undefined || !(got.clock || (got.day && !less.minutes))) return got.cannot ? { cannot: got.cannot } : { unsure: true };
    const event = resolve(got, now, zone);
    if (!event.at) return event;
    const p = partsAt(event.at - less.minutes * 60_000, zone), at = instant(p.y, p.m, p.d - less.days, p.h, p.mi, zone);
    return at > now ? { at, guessed: event.guessed } : { passed: true };
  }
  if (got.cannot) return { cannot: got.cannot };
  if (got.after !== undefined) return got.after * 60_000 > FIVE_YEARS ? { cannot: "far" } : { at: now + got.after * 60_000 };
  const base = partsAt(now, zone), { day, part } = got, given = got.clock;
  const on = (y, m, d) => {
    const today = !day || (day.days === 0);
    if (given && !given.sure && part === undefined && today) {
      // "At 9", said at ten in the morning, is this evening. Nobody means three at night, unless it is nearly that.
      for (const h of [given.h % 12, given.h % 12 + 12, ...(day ? [] : [given.h % 12 + 24, given.h % 12 + 36])]) {
        const at = instant(y, m, d, h, given.m, zone);
        if (at > now && ((h % 24 >= 7 && h % 24 <= 22) || at - now < 3 * 3600_000)) return at;
      }
      return 0;
    }
    if (given) return instant(y, m, d, hourOf(given, part), given.m, zone);
    const free = part !== undefined ? [part] : today ? [9, 13, 18, 21] : [9];
    return free.map((h) => instant(y, m, d, h, 0, zone)).find((at) => at > now + 20 * 60_000 || !today) ?? (day && part === undefined ? now + 3600_000 : 0);
  };
  const guessed = !given;
  if (got.repeat) {
    const hour = given ? hourOf(given, part) % 24 : part ?? 9, time = `${String(hour).padStart(2, "0")}:${String(given?.m ?? 0).padStart(2, "0")}`;
    const today = new Date(Date.UTC(base.y, base.m - 1, base.d)).getUTCDay(), r = got.repeat;
    if (day && (r.days ? r.days.length || (day.weekday === undefined) : day.d === undefined || day.ahead)) return { unsure: true };
    const repeat = { ...(r.days ? { days: r.days.length ? r.days : [day?.weekday ?? today] } : r.month !== undefined ? { month: r.month || (day?.d ?? base.d) }
      : { year: r.year || `${day?.m ?? base.m}-${day?.d ?? base.d}` }), clock: time };
    const at = next(repeat, now, zone);
    return at ? { at, repeat, guessed } : { cannot: "repeat" };
  }
  let at;
  if (!day) {
    at = on(base.y, base.m, base.d);
    if (at <= now) at = given || part !== undefined ? on(base.y, base.m, base.d + 1) : 0;
  } else if (day.weekday !== undefined) {
    const today = new Date(Date.UTC(base.y, base.m - 1, base.d)).getUTCDay(), ahead = (day.weekday - today + 7) % 7;
    at = on(base.y, base.m, base.d + ahead + (!ahead && day.next ? 7 : 0));
    if (at <= now) at = on(base.y, base.m, base.d + ahead + 7);
  } else if (day.d !== undefined) {
    const ends = (y, m) => day.d <= monthEnd(y, m);
    if (day.m) {
      at = ends(day.y ?? base.y, day.m) ? on(day.y ?? base.y, day.m, day.d) : 0;
      for (let n = 1; !day.y && at <= now && n <= 8; n++) at = ends(base.y + n, day.m) ? on(base.y + n, day.m, day.d) : 0;
    } else {
      for (let n = day.ahead ?? 0; n < 4 && !(at > now); n++) {
        const month = new Date(Date.UTC(base.y, base.m - 1 + n, 1)), y = month.getUTCFullYear(), m = month.getUTCMonth() + 1;
        at = day.last ? on(y, m, monthEnd(y, m)) : ends(y, m) ? on(y, m, day.d) : 0;
      }
    }
  } else if (day.months) {
    const month = new Date(Date.UTC(base.y, base.m - 1 + day.months, 1)), y = month.getUTCFullYear(), m = month.getUTCMonth() + 1;
    at = on(y, m, Math.min(base.d, monthEnd(y, m)));
  } else at = on(base.y, base.m, base.d + day.days);
  if (!(at > now)) return { passed: true };
  return at - now > FIVE_YEARS * 1.01 ? { cannot: "far" } : { at, guessed, ...((given || part !== undefined) && !day && { hour: true }) };
}

/* The words around it */

const DIGITS = /[०-९]/g;
const tidy = (text) => text.normalize("NFC").replace(DIGITS, (d) => String(d.charCodeAt(0) - 0x0966));
const NOISE = "(?:please|pls|plz|kindly|thanks|thank\\s+you|ok(?:ay)?|na|ji|bhai|yaar)";
const MOVES = new RegExp(`^(?:(?:no|nahi|sorry|actually|make|move|change|set|snooze|it|that|this|to|till|until|for|better|then|rather|remind|me|again|mujhe|phir|fir|se|${NOISE})(?:[\\s,.!]+|$))+`, "iu");
const AFTERWARDS = new RegExp(`^[\\s,.!?]*(?:(?:${NOISE}|instead|again|then|karo|kar\\s+do|kardo|yaad\\s+dilana|remind\\s+me)[\\s,.!?]*)*$`, "iu");

// Is this only a time, such as "make it Friday at 6" or "kal subah"? Then the same as from `resolve`, else null.
export function onlyTime(words, now, zone) {
  const text = tidy(words).trim();
  if (!text || text.length > 80) return null;
  const from = text.match(MOVES)?.[0].length ?? 0;
  for (const rest of [text, text.slice(from), `at ${text.slice(from)}`, `in ${text.slice(from)}`, `on ${text.slice(from)}`]) {
    const found = groups(rest);
    if (found.length === 1 && !found[0].clash && /^[\s,]*$/.test(rest.slice(0, found[0].start)) && AFTERWARDS.test(rest.slice(found[0].end))) {
      const done = resolve(found[0].got, now, zone);
      return done.unsure ? null : done;
    }
  }
  return null;
}

const POLITE = "(?:(?:hey|hi|hello|ok|okay|so|and|also|then|please|pls|plz|kindly|just|can|could|will|would|you|u|i|want|need|like|to|d)[\\s,]+)*";
const ORDERS = new RegExp(`(?<![\\p{L}\\p{N}])(?:remind\\s+(?:me|us)|(?:set|add|create|make|put|schedule|give|keep)(?:\\s+up)?(?:\\s+(?:me|us))?(?:\\s+(?:a|an|the|another|one))?(?:\\s+new)?\\s+reminder|(?:please\\s+)?(?:don['’]?t|do\\s+not)\\s+let\\s+me\\s+forget)(?![\\p{L}\\p{N}])`, "iu");
const LABEL = /^reminder(?=\s*[:,-]|\s+(?:to|for|about|on|at|in|that)\s)/iu;
// "Remember to buy milk" is only a reminder with a time in it. Without one it stays a note.
const MAYBE = /^(?:please\s+)?(?:(?:remember|(?:don['’]?t|do\s+not)\s+forget)\s+to|(?:yaa?d\s+rakh(?:na|o|iye|iyega)|याद\s+रख(?:ना|ो|िए|िएगा))(?:\s+(?:ki|कि))?)(?![\p{L}\p{M}])/iu;
const HINDI = new RegExp(`(?<![\\p{L}\\p{M}])(?:(?:yaa?d|याद)\\s+(?:dilana|dilaana|dilao|dilaao|dilwana|dila\\s*(?:dena|do|de|dijiye|dijiyega|dijiega)|kara\\s*(?:dena|do)|karana|karwana|दिलाना|दिलाओ|दिला\\s+(?:देना|दो|दे|दीजिए|दीजिएगा)|करा\\s+(?:देना|दो))|remind\\s*(?:karna|karo|kara?\\s*(?:do|dena|de|dijiye)|करना|करो|कर\\s+(?:दो|देना))|(?:ka\\s+|ki\\s+|का\\s+)?(?:ek\\s+)?(?:reminder|रिमाइंडर)\\s+(?:laga(?:o|na)?|set|add|bana(?:o|na)?|daal|dal|लगा(?:ओ|ना)?|सेट)(?:\\s*(?:karo|karna|kar\\s*do|kar\\s*dena|do|dena|dijiye|करो|कर\\s+दो|कर\\s+देना|दो|देना))?)(?![\\p{L}\\p{M}])`, "iu");
const ASKED = /^\s*(?:of\s+)?(?:what|who|whom|whose|where|which|how|why|whether|if|when\s+(?:is|was|did|does|do|are|were|will))(?![\p{L}])/iu;

const LEADS = /^[\s,.:;–-]*(?:(?:that|to|about|for|of|before|regarding|and|ki|कि|ke\s+liye|के\s+लिए)(?![\p{L}\p{M}])[\s,:;–-]*)?/iu;
const ME = /(?<![\p{L}\p{M}])(?:mujhe|mujhko|muje|mere\s+ko|hame|hamein|humein|मुझे|मुझको|हमें)(?![\p{L}\p{M}])\s*/iu;
const LAST = new RegExp(`(?<=[\\s,;:–-])(?:${NOISE}|and|at|on|by|ke\\s+liye|के\\s+लिए)$`, "iu");
// In steps, because one pattern for all of it can take very long.
const ending = (text) => {
  for (let left = text; ; text = left) {
    left = text.replace(/(?<![\s.,;:!–-])[\s.,;:!–-]+$/u, "").replace(LAST, "");
    if (left === text) return left;
  }
};
const clean = (text, polite) => {
  let left = text.replace(/[^\S\n]+/g, " ").replace(/ ([,.!?])/g, "$1").trim();
  left = ending(left.replace(LEADS, "").replace(LEADS, ""));
  return (polite ? ending(left.replace(/[?？]+$/, "")) : left).trim();
};

// Words that speak of a time in a way that is not understood here.
const HINT = /(?<![\p{L}\p{M}])(?:weeks?|months?|years?|days?|hours?|minutes?|morning|afternoon|evening|night|noon|before|until|till|end of|beginning|lunch|dinner|breakfast|office|work|birthday|christmas|diwali|holi|eid|new year|first|last|second|third|baje|hafte|mahine|din|ghante|\d{1,2}(?:st|nd|rd|th)|\d{1,2}[:.]\d{2}|subah|shaam|raat|बजे|हफ्ते|महीने|सुबह|शाम|रात)(?![\p{L}\p{M}])/iu;

// The same next to a time that was found: "tomorrow before lunch", "the second Monday of January".
const HARD = /(?<![\p{L}\p{M}])(?:(?:before|after|until|till)\s+(?:the\s+)?(?:lunch|dinner|breakfast|office|work|school|sunset|sunrise)|(?:end|beginning|start|middle) of|(?:first|second|third|fourth|last)\s*$|of (?:every |each |the |next )?(?:month|year|week|january|february|march|april|may|june|july|august|september|october|november|december)(?![\p{L}]))/iu;

// What these words ask to be reminded of, or null if they do not ask for that.
// {text, at, repeat, guessed}: understood. Without `at`: no time was found, or `passed` or `cannot` says why there is none.
// unsure: an AI may understand the time better.
export function reminder(words, now, zone) {
  const all = tidy(words).trim();
  if (!all || all.length > 1000 || /^[?？]/.test(all)) return null;
  const order = all.match(ORDERS), hindi = all.match(HINDI), label = all.match(LABEL), maybe = all.match(MAYBE);
  let before = "", body, ends = false, noun = false, own = "";
  if (order) {
    before = all.slice(0, order.index).replace(new RegExp(`^${POLITE}`, "iu"), "").replace(/[\s,]+$/, "").replace(/(?:^|\s+)(?:please|pls|can\s+you|could\s+you|will\s+you)$/iu, "");
    body = all.slice(order.index + order[0].length);
    const alone = before && groups(before);
    if (before && !(alone.length === 1 && /^[\s,]*$/.test(before.slice(0, alone[0].start)) && /^[\s,]*$/.test(before.slice(alone[0].end)))) {
      // "Call Raj tomorrow at 5, remind me."
      const full = all.slice(0, order.index).replace(/[\s,]+$/, "").replace(/(?:^|\s+)(?:please|pls|can\s+you|could\s+you|will\s+you)$/iu, "").trim();
      const event = full.replace(/[\s,]+(?:and|so|then|aur)$/iu, "");
      if (/^[\s.,!?]*(?:please|pls|plz|thanks)?[\s.!?]*$/iu.test(body)) {
        if (!alone.length || before.split(/\s+/).length < 2) return null;
        body = event;
      } else {
        // "Dentist tomorrow at 5. Remind me at 4." But not "Raj will remind me at 4".
        const stops = /[.,;:!\n–-]\s*(?:(?:and|so|then|please|pls|can\s+you|could\s+you)\s+)*$/iu.test(all.slice(0, order.index)) || event !== full || /^[\s]*$/.test(before.slice(alone.at(-1)?.end ?? 0));
        if (!stops || (ASKED.test(body) && !groups(body).length)) return null;
        const said = body.replace(/^\s*(?:on\s+)?the\s+(?:day\s+before|previous\s+day)(?=\s*(?:$|[,.!?]|to\s|about\s))/iu, " a day before").replace(/^([^,.;!?]{1,30}?)\s+earlier(?![\p{L}])/iu, "$1 before");
        const when = groups(said)[0], rest = when && said.slice(when.end).replace(when.got.less ? /^\s*(?:before|prior)(?![\p{L}])(?:\s+(?:to\s+)?(?:it|that|then|(?:the|my)\s+[\p{L}]+)(?![\p{L}]))?/iu : "", "");
        if (!when || said.slice(0, when.start).trim() || !(AFTERWARDS.test(rest) || /^[\s,]*(?:to|about|that|for|and|because)\s/iu.test(rest))) {
          return alone.length ? { text: clean(`${event.replace(/[\s.,;:!–-]+$/u, "")}, ${body.replace(LEADS, "")}`, true), unsure: true } : null;
        }
        [body, own] = [`${event} ¦ ${said.slice(when.start, when.end)}${when.got.less ? " before" : ""} ${rest}`, "after"];
      }
      [before, ends] = ["", true];
    }
    if (/reminder$/iu.test(order[0])) {
      if (/^[\s\p{L},]*(?<![\p{L}])i\s*$/iu.test(all.slice(0, order.index))) return null; // "I set a reminder for 5"
      noun = !ends && !/^\s*(?:$|[\p{P}]|(?:to|for|about|that|of|on|at|by|in|again|please|pls|me)(?![\p{L}]))/iu.test(body); // "add reminder emails"
    }
  } else if (hindi) {
    if (/^\s*(?:kiya|kiye|tha|thi|the|hua|hai|ho\s+gaya)(?![\p{L}])/iu.test(all.slice(hindi.index + hindi[0].length))) return null;
    // "Yeh gaana bachpan ki yaad dila de" speaks of something else, unless it has a time.
    noun = /(?:de|दे)$/iu.test(hindi[0]) && /(?:^|\s)(?:ki|की)\s*$/iu.test(all.slice(0, hindi.index));
    // What stands before "yaad dilana" and after it is kept apart, because "kal subah yaad dilana ki 5 baje" has two times.
    const parts = [all.slice(0, hindi.index).replace(ME, ""), all.slice(hindi.index + hindi[0].length).replace(ME, "")].map((part) => part.trim());
    parts[0] = parts[0].replace(/(?:^|\s)(?:ka|ki|ke\s+liye|का|की|के\s+लिए|ye|yeh)$/iu, "").trim();
    body = parts.filter((part) => /[\p{L}\p{N}]/u.test(part)).join(" ¦ ");
    if (parts[0]) own = "before";
    // "Kya usne yaad dila diya?" asks something. "Kya aap yaad dila doge" asks for it.
    body = body.replace(/^(?:kya|क्या)\s+(?:aap|tum|tu|आप|तुम)\s+/iu, "").replace(/(?:^|\s)(?:ka|ki|ke\s+liye|का|की|के\s+लिए|ye|yeh|ki)\s*$/iu, "");
    ends = true;
  } else if (label && !all.includes("\n")) body = all.slice(label[0].length);
  else if (maybe) body = all.slice(maybe[0].length);
  else return null;
  if (!ends && !before && ASKED.test(body) && !groups(body).length) return null;

  const found = groups(body), used = [];
  let got = {}, unsure = false;
  const take = (group, always) => {
    if (!always && clashes(got, group.got)) return false;
    got = { ...group.got, ...got };
    unsure ||= group.clash;
    return true;
  };
  if (before) take(groups(before)[0], true);
  // The time right before "yaad dilana", or alone after "remind me", is the one that is wanted. Others are of the event.
  const wall = body.indexOf("¦"), timed = (g) => !g.got.less && (g.got.clock || g.got.part !== undefined || g.got.after !== undefined);
  const here = own === "before" ? found.filter((g) => wall < 0 || g.end <= wall) : [];
  // "Kal 5 baje flight hai, 3 baje pack karna yaad dilana": the time of the last part of the sentence.
  const lately = here.length > 1 && timed(here.at(-1)) && /[,.;!?।]/u.test(body.slice(here.at(-2).end, here.at(-1).start)) ? here.at(-1) : null;
  const near = own === "after" ? found.find((g) => g.start > wall)
    : own ? found.findLast((g) => (wall < 0 || g.end <= wall) && /^[\s,]*(?:ko|pe|par|se|ke\s+liye|को|पर|से)?[\s,¦]*$/iu.test(body.slice(g.end, wall < 0 ? undefined : wall))) ?? lately : null;
  if (near && take(near)) used.push(near);
  let event = null;
  // It has its own time, so of the event only the day counts, and that it comes again.
  const apart = Boolean(near) && timed(near);
  if (apart && got.after === undefined) {
    let of = {};
    for (const g of found.filter((g) => g !== near && (wall < 0 ? g.start < near.start : g.end <= wall) && !g.got.less)) {
      if (g.got.after !== undefined || clashes(of, g.got)) continue;
      of = { ...of, ...g.got };
      if (!got.day && !got.repeat && Object.keys(g.got).join() === "day") used.push(g);
    }
    const borrowed = !got.day && !got.repeat && !got.cannot, same = borrowed || (got.day && JSON.stringify(got.day) === JSON.stringify(of.day));
    if (borrowed) for (const kind of ["day", "repeat", "cannot"]) if (of[kind]) got[kind] = of[kind];
    const begins = !of.cannot && (of.clock || of.part !== undefined) ? resolve(of, now, zone).at : 0;
    if (begins && !of.repeat) event = { at: begins };
    if (begins && same) {
      const p = partsAt(begins, zone);
      if (!of.repeat) got.day = { d: p.d, m: p.m, y: p.y };
      if (got.clock && !got.clock.sure && got.part === undefined) {
        // "Movie at 9 pm, remind me at 8": of the two the last one before it begins.
        const hour = [got.clock.h % 12 + 12, got.clock.h % 12].find((h) => {
          const early = h * 60 + got.clock.m - p.h * 60 - p.mi;
          return (of.clock ? early < 0 : early <= 0) && (of.repeat || instant(p.y, p.m, p.d, h, got.clock.m, zone) > now);
        });
        if (hour === undefined) unsure = true;
        else {
          got.clock = { h: hour, m: got.clock.m, sure: true };
          unsure ||= hour < 6 && !of.clock;
        }
      }
    }
  }
  const head = !near && found[0] && /^[\s,:;–-]*(?:(?:for|to|about|again)\s+)?$/iu.test(body.slice(0, found[0].start)) ? found[0] : null;
  if (head && take(head, !before)) used.push(head);
  // "Remind me tomorrow that the meeting is at 5": what comes after "that" is not the time of the reminder.
  const told = (head || before) && /^[\s,¦]*(?:that|ki|कि)(?![\p{L}\p{M}])/iu.test(body.slice(used.at(-1)?.end ?? 0));
  const whole = () => got.after !== undefined || (got.clock && (got.day || got.repeat));
  const fixed = Boolean(got.clock || got.part !== undefined || got.after !== undefined || got.less);
  const part = got.clock ? undefined : got.part;
  // "Yaad dilana kal subah ki 5 baje doctor hai": is that five in the morning?
  if (hindi && !own && found[0] && /\s(?:ki|कि)\s/iu.test(body.slice(found[0].start, found[0].end))) unsure = true;
  if (!told && !apart) {
    for (const group of found.toReversed()) {
      if (used.includes(group) || (own === "after" && group.start > wall)) continue;
      if (near && own === "before" && wall >= 0 && group.start > wall) {
        if (fixed || /^[\s¦]*(?:ki|कि)(?![\p{L}\p{M}])/iu.test(body.slice(wall))) continue;
        unsure = true;
      }
      if (whole() && !group.got.less) {
        if ((!fixed || own === "before") && !group.bare && group.got.clock) unsure = true;
        continue;
      }
      // "Remind me tomorrow to read John 3:16" may mean a time or not.
      if (group.bare === "weak" && got.day) { unsure = true; continue; }
      if (take(group)) {
        used.push(group);
        // "Tomorrow morning about the party at 8 pm": two times.
        if (part !== undefined && group.got.clock && odd(group.got.clock, part)) unsure = true;
      } else if (group.got.clock && (near || !fixed)) {
        // "Flight tomorrow at 5, remind me at 3": tomorrow too. "Raj tomorrow at 5 and Neha at 6": probably.
        if (group.got.day && !got.day && got.after === undefined) got.day = group.got.day;
        unsure = true;
      }
    }
  }
  let left = "", at = 0;
  for (const { start, end } of used.toSorted((a, b) => a.start - b.start)) {
    left += `${body.slice(at, start)} `;
    at = end;
  }
  left += body.slice(at);
  const text = clean(left.replace(/[\s,.;]*¦\s*(?:before(?![\p{L}]))?\s*(?:(?:ki|कि|to|about|that)(?![\p{L}\p{M}])\s*)?/giu, ", ").replace(/^, |, $/g, ""), Boolean(order));
  const soft = !order && !hindi, none = !Object.keys(got).length, done = none ? {} : resolve(got, now, zone);
  // Without a clear time these are more likely something else, see the tests.
  if ((soft || noun) && !done.at && !done.cannot) return null;
  if (none && order && !ends && !before && /[?？]\s*$/.test(all) && !/^\s*(?:to|about|that|for|[?？])/iu.test(body)) return null;
  if (none) return { text, unsure: HINT.test(left) };
  // Reminded only after it has begun? Then something was read wrongly.
  if (event && !(done.at < event.at)) {
    unsure = true;
    const p = done.at && partsAt(done.at, zone), earlier = p && instant(p.y, p.m, p.d - 1, p.h, p.mi, zone);
    if (earlier > now && earlier < event.at) done.at = earlier; // "the exam is at 11, remind me at night"
  }
  if (doubtful(body, used, got, left)) {
    if (done.repeat) return { text, cannot: "repeat", unsure: false, ...(soft && { soft }) };
    unsure = true;
  }
  return { text, ...done, unsure: !done.cannot && !done.repeat && Boolean(unsure || done.unsure || HARD.test(left)), ...(soft && { soft }) };
}

// A number, a day or an "every" that was left over where it belongs to the time: then the time is read wrongly.
const DAYISH = new RegExp(`(?<![\\p{L}\\p{N}])(?:\\d{1,2}(?:st|nd|rd|th)|\\d{1,2}[./-]\\d{1,2}|(?:on|by|before|after|until|till)\\s+(?:the\\s+)?(?:diwali|deepavali|holi|eid|christmas|xmas|easter|new\\s+year|${any(WEEKDAYS)}|${MONTH}|\\d{1,2}(?=\\s|$))|(?:diwali|holi|eid|दिवाली|होली|ईद)\\s+(?:ko|par|pe|ke\\s+din|को|पर|के\\s+दिन)|^\\s*(?:som|guru|ravi|shani)\\s+ko)(?![\\p{L}\\p{N}])`, "iu");
const UNREAD = new RegExp(`(?:(?<![\\p{L}\\p{N}])(?:\\d{1,3}|${TENS}|${UNIT}|and\\s+a|${ODD}))\\s*$`, "iu");
const COUNTS = new RegExp(`^(?:\\d|${TENS}|${ODD}|(?:${any(NUMBERS)}|quarter|half)(?![\\p{L}\\p{M}]))`, "iu");
function doubtful(body, used, got, left) {
  if (!got.day && !got.repeat && got.after === undefined && DAYISH.test(left)) return true;
  return used.some(({ start, end, got: piece }) => {
    const before = body.slice(0, start), after = body.slice(end), own = body.slice(start, end);
    if (/(?<![\p{L}])(?:every|each|har|हर)(?:\s+[\p{L}]+)?\s*$/iu.test(before) && (piece.day || piece.after !== undefined || piece.clock)) return true;
    if (piece.clock && /^\s*(?:(?:,|and|&|or|aur|और)\s*(?:at\s+)?)?\d{1,2}(?::\d{2})?\s*(?:$|[,.!?]|(?:and|or|to|aur|am|pm|baje|बजे)(?![\p{L}]))/iu.test(after)) return true;
    return (piece.clock || piece.after !== undefined) && COUNTS.test(own) && UNREAD.test(before);
  });
}

/* Saying it */

const two = (n) => String(n).padStart(2, "0");
const clockText = (h, mi) => `${h % 12 || 12}:${two(mi)} ${h < 12 ? "am" : "pm"}`;
export const clockOf = (ms, zone) => { const p = partsAt(ms, zone); return `${two(p.h)}:${two(p.mi)}`; };
export const dayPlus = (ms, days, hhmm, zone) => {
  const p = partsAt(ms, zone), [h, mi] = hhmm.split(":").map(Number);
  return instant(p.y, p.m, p.d + days, h, mi, zone);
};

// "tomorrow, Friday 26 December, at 5:00 pm"
export function sayTime(ms, now, zone) {
  const p = partsAt(ms, zone), n = partsAt(now, zone), ahead = Math.round((Date.UTC(p.y, p.m - 1, p.d) - Date.UTC(n.y, n.m - 1, n.d)) / 86_400_000);
  const day = `${DAY_NAMES[new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay()]} ${p.d} ${MONTH_NAMES[p.m - 1]}${p.y === n.y ? "" : ` ${p.y}`}`;
  const time = clockText(p.h, p.mi);
  return ahead === 0 ? `today at ${time}` : ahead === 1 ? `tomorrow, ${day}, at ${time}` : `on ${day} at ${time}`;
}

const nth = (d) => `${d}${d % 100 >= 11 && d % 100 <= 13 ? "th" : { 1: "st", 2: "nd", 3: "rd" }[d % 10] ?? "th"}`;
export function sayRepeat({ days, month, year, clock: time }) {
  const [h, mi] = time.split(":").map(Number);
  const which = days ? (days.length === 7 ? "every day" : String(days) === "1,2,3,4,5" ? "every weekday"
    : `every ${days.map((d) => DAY_NAMES[d]).join(", ").replace(/, ([^,]*)$/, " and $1")}`)
    : month ? `every month on the ${nth(month)}` : `every year on ${Number(year.split("-")[1])} ${MONTH_NAMES[Number(year.split("-")[0]) - 1]}`;
  return `${which} at ${clockText(h, mi)}`;
}
