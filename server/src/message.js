// Turns a Telegram message into one row. No network and no storage here.

import { key } from "./graph.js";

export const MAX_FILE = 20 * 1024 * 1024; // Telegram bots cannot download more

const TRACKING = /^(utm_\w+|igsh|igshid|fbclid|gclid|si|feature|ref_src)$/i;

export function cleanUrl(text) {
  let url;
  try {
    url = new URL(text);
  } catch {
    return "";
  }
  if (!/^https?:$/.test(url.protocol)) return "";
  const drop = [...url.searchParams.keys()].filter((name) => TRACKING.test(name));
  for (const name of drop) url.searchParams.delete(name);
  // X adds who shared it (s, t). Elsewhere t can be a real value, such as a time in a video.
  if (/(^|\.)(x|twitter)\.com$/.test(url.hostname)) {
    url.searchParams.delete("s");
    url.searchParams.delete("t");
  }
  return url.toString();
}

const written = (text) => [...text.matchAll(/https?:\/\/[^\s<>"]+/gi)]
  .map((m) => ({ at: m.index, url: m[0].replace(/[.,;:!?'"]+$/, "") }));
const hidden = (message) => (message.entities ?? message.caption_entities ?? [])
  .filter((e) => e.type === "text_link").map((e) => ({ at: e.offset, url: e.url }));

export const firstUrl = (message, typed) => cleanUrl((written(typed)[0] ?? hidden(message)[0])?.url ?? "");

const clocks = new Map();
// "2026-12-23 10:25" where the owner lives.
export function local(iso, zone) {
  if (!clocks.has(zone)) {
    clocks.set(zone, new Intl.DateTimeFormat("sv-SE", { timeZone: zone, dateStyle: "short", timeStyle: "short" }));
  }
  return clocks.get(zone).format(new Date(iso));
}

// What the PC needs to know about a stored message besides its row.
export function details({ raw, kind, typed, created_at }, zone) {
  const message = JSON.parse(raw);
  const sentAt = message.date ? new Date(message.date * 1000).toISOString() : created_at;
  // A place's words come from the map, not from the owner.
  const ownText = !notOwn(message) && kind !== "place" && Boolean(typed);
  const links = [...written(message.text ?? message.caption ?? ""), ...hidden(message)]
    .sort((a, b) => a.at - b.at).map((l) => cleanUrl(l.url)).filter(Boolean);
  return { sent: local(sentAt, zone).slice(0, 10), sent_at: sentAt,
    own: ownText || (!notOwn(message) && Boolean(message.voice)), own_text: ownText,
    links: [...new Set(links)].slice(0, 30) };
}

// Forwarded, also in the older way, or written by another bot.
export const notOwn = (m) => Boolean(m.forward_origin ?? m.forward_from ?? m.forward_from_chat
  ?? m.forward_sender_name ?? m.forward_date ?? m.via_bot);

// "Can you save it under December jobs?" is an order about what you sent and no question about the notes. The whole message
// has to be one, with a word that points at it, or a question or a new thought would be taken for it.
const START = "(?:(?:hey|hi|ok|okay|and|so|then|please|pls|plz|also|yes|no) )*";
const POLITELY = "(?:(?:can|could|will|would) (?:you|u) |i (?:want|need|would like) (?:you )?to |i d like (?:you )?to )";
const THING = "(?:photo|foto|picture|pic|image|screenshot|video|recording|audio|voice note|file|link|post|reel|note|message)s?";
const IT = `(?:(?:it|this|that|these|those|them)(?: (?:one|${THING}))?|(?:the|my|its)(?: last)? (?:${THING}|title|name|tags?|city|summary))`;
const PUT = "(?:save|put|add|keep|store|file|move|tag|sort|mark|label|rename|change|set|link|group)";
const ENDS = "(?: (?:too|also|please|pls|plz|ok|okay|na|now|there|here|thanks))*";
const WHERE = "(?: (?:in|into|inside|under|to|as|with|for|on|at|by|somewhere) .+)?";
const FILE_IT = [`${START}${POLITELY}?(?:(?:please|pls|plz|kindly|also|just|maybe) )*${PUT} ${IT}${ENDS}${WHERE}${ENDS}`,
  `${START}${IT} (?:should|must|has to|needs to) (?:go|be (?:saved|filed|put|kept|added|moved)) (?:in|into|under|to|with) .+`];
const HINDI_THING = `(?:${THING}|फोटो|तस्वीर|वीडियो|लिंक|नोट)`.normalize("NFKC");
const HINDI_PUT = `(?:(?:save|add|note|tag|move|store|सेव|ऐड|नोट) (?:karo|kardo|kar do|kar lo|kar lena|kar dena|kar de|kar dijiye|karna|karke rakhna|karke rakho|kar sakte (?:ho|hai|hain)|करो|कर दो|कर लो|कर लेना|कर देना|कर दीजिए|करना|कर सकते (?:हो|हैं))|(?:rakh|daal|dal|रख|डाल) (?:do|dena|lo|lena|de|दो|देना|लो|लेना)|rakho|rakhna|daalo|dalo|daalna|dalna|रखो|रखना|डालो|डालना)`;
FILE_IT.push(`${START}(?:kya |क्या )?(?:(?:aap|tum|tu|आप|तुम) )?(?:isko|ise|isse|inko|इसे|इसको|इनको|(?:is|ye|yeh|इस|यह|ये) ${HINDI_THING}(?: (?:ko|को))?|(?:ye|yeh|यह|ये)(?= ${HINDI_PUT}))(?: .+)? ${HINDI_PUT}${ENDS}`);
const FILES = new RegExp(`^(?:${FILE_IT.join("|")})$`.normalize("NFKC"));
const ASKING = new Set("which how whether kya kab kyun kyu kaise kis kaun kahan kitna kitne kitni क्या कब क्यों कैसे किस कौन कहाँ कहां कितना कितने कितनी".split(" ").map(key));
const plainly = (text) => key(text).replace(/\.+( |$)/g, "$1").trim();
export function isFiling(text) {
  // New words after a colon or in a second sentence, and numbers, are something of their own.
  if (/\n|[.!?？।:;]\s+\S|\d{5}|^\s*\?/.test(text.trim())) return false;
  const plain = plainly(text), words = plain.split(" ");
  return words.length <= 25 && FILES.test(plain) && !words.some((w, i) => ASKING.has(w) && !(i < 2 && ["kya", key("क्या")].includes(w)));
}
// "Can you add a reminder to call Raj?" is something new to save.
const NEW = new RegExp(`^${START}${POLITELY}(?:(?:please|pls|also|just) )*(?:(?:note|remember)(?: down)? that .+|(?:add|save|make|create) (?:a|an) (?:reminder|note|task|idea)(?: .+)?|(?:add|put) (?!up |together ).+ (?:to|on|in) my (?:\\S+ )?list${ENDS})$`);
export const isWish = (text) => isFiling(text) || (!/^\s*\?/.test(text) && NEW.test(plainly(text)));

// A "?" in front always asks. At the end it asks only in one line, because posts often close with a question.
const isMarked = (message, typed) => !notOwn(message)
  && (typed.startsWith("?") || (/[?？]$/.test(typed) && !typed.includes("\n") && !isWish(typed)));
const ASKS = new Set(`show find list which what where who batao dikhao dikha dhundo dhoondo kaun kaunsa kaunsi
  kahan kitne kitni बताओ दिखाओ ढूंढो ढूँढो ढूंढ़ो कौन कौनसा कौनसी कहाँ कहां कितने कितनी`.split(/\s+/).map(key));
// In Hindi the word that asks often comes last, or in the middle.
const ASKS_LAST = /(^| )(dikhao|batao|dhundo|dhoondo|dikha do|bata do|दिखाओ|बताओ|ढूंढो|दिखा दो|बता दो|दिखाइए|बताइए)$/;
const HOW_MANY = new Set("kitne kitni kitna कितने कितनी कितना".split(" ").map(key));
const CHANGES = new Set(["drop", "remove", "replace", "add", "use"]);
const NOTES = /^(what (an?|if)|which (is why|means)|who (knew|knows)|where there|list of|find (out|time)|show (up|off|don t))( |$)/;

// "I remember there was something about a GitHub repo", "I am looking for the link I saved", "can you find my note on SEO":
// also questions, if they name something that can be saved or say that it was. "I remember there was a dog" is a thought.
const SAVED = "(?:something|(?:git ?hub|link|repo|repository|post|reel|video|note|website|site|tool|app|article|photo|picture|screenshot|pdf|file|document|page|thread|tweet|recording)s?)";
const I_SAVED = "i (?:had |have |ve )?(?:saved|sent|shared|bookmarked|noted)";
const RETRIEVE = "retr[a-z]*v[a-z]*"; // it is often misspelt
const RECALLS = new RegExp(`^${START}(?:${[
  `i (?:do |still |also |just |vaguely |kind of )*(?:remember|recall) (?:that )?(?:there (?:was|were|is) |i |saving |sending |seeing )(?=.*\\b${SAVED}\\b).+`,
  `(?:(?:i am|i m|im) )?(?:looking for|trying to (?:find|remember|recall|${RETRIEVE})) .*\\b(?:${I_SAVED}|my notes)\\b.*`,
  `(?:did|have|do) i (?:save|saved|have|send|sent|note|noted) .*\\b${SAVED}\\b.*`,
  `(?:${POLITELY}|please )(?:find|show|search|look for|give|get|tell|${RETRIEVE}) .*\\b(?:${I_SAVED}|my (?:saved )?${SAVED})\\b.*`,
].join("|")})$`);
const ONLINE = /(^| )(online|web|internet|net|google)( |$)/;

// "No, find that for me", "I needed to retrieve the info": what you sent before was a question. The word for finding
// alone is not enough, because "find this" after a note asks the PC to look for it online.
const OBJECT = "(?:it|that|this|them|those|that one|(?:(?:the|that|this|my) )?(?:info|information|note|notes|link|repo|thing|details|data))";
const SEEKS = new RegExp(`^(?=no+ |nope |nahi |.*\\b${RETRIEVE}\\b|.* my notes\\b)(?:(?:no+|nope|nahi|but|please|pls) )*`
  + `(?:i (?:just |only |really )?(?:need|needed|want|wanted|meant|am trying|was trying) (?:${OBJECT} )?)?(?:you )?(?:to )?(?:please |just )?`
  + `(?:find|search(?: for)?|look for|get|give|show|fetch|${RETRIEVE}) (?:me )?${OBJECT}(?: back)?(?: (?:from|in) my notes)?(?: for me)?(?: (?:please|pls))?$`);
export const seeksIt = (text) => SEEKS.test(plainly(text)) && !ONLINE.test(plainly(text));

// "Show my marketing websites" is a question without its mark. When unsure it is a note: the PC looks again.
export function isRequest(message) {
  const text = message.text?.trim() ?? "";
  const plain = key(text), words = plain.split(" ");
  // More words after a full stop or a colon: "What works: short hooks".
  const recalls = words.length <= 30 && RECALLS.test(plain) && !ONLINE.test(plain);
  if (words.length < 2 || (words.length > 12 && !recalls) || /\n|!|[.:;।]\s/.test(text) || notOwn(message) || isWish(text)) return false;
  return recalls || (ASKS.has(words[0]) || plain.startsWith("how many ") || ASKS_LAST.test(plain) || words.some((w) => HOW_MANY.has(w)))
    && !NOTES.test(plain)
    && !words.some((w) => CHANGES.has(w));
}

export const saysPrivate = (heard) => /^[^\p{L}]*(private\b|प्राइवेट)/iu.test(heard);

// The owner's own short recording. Longer ones and forwarded ones are material to read on the PC.
export const isSpoken = (message) => Boolean(message.voice) && message.voice.duration <= 60 && !notOwn(message);

// Is what was heard one question? When unsure it stays a voice note.
export function asksAloud(heard) {
  const text = heard.trim(), plain = key(text).replace(/\.+$/, ""), words = plain.split(" ");
  if (words.length < 2 || words.length > 25 || saysPrivate(text) || /[.!?？।]\s+\S/.test(text)
    || isWish(text) || words.some((w) => CHANGES.has(w))) return false;
  return /[?？]$/.test(text) || ASKS_LAST.test(plain) || isRequest({ text: text.replace(/[.।]+$/, "") });
}

function attachment(message) {
  if (message.photo?.length) {
    return { kind: "photo", mime: "image/jpeg", ...message.photo.at(-1) };
  }
  // An animation also arrives as a document, so it has to be looked for first.
  const kinds = { voice: "voice", audio: "voice", video: "video", video_note: "video",
                  animation: "video", document: "file" };
  for (const [key, kind] of Object.entries(kinds)) {
    const file = message[key];
    if (!file) continue;
    const mime = file.mime_type ?? { voice: "audio/ogg", video: "video/mp4" }[kind] ?? "";
    const real = kind !== "file" ? kind
      : mime.startsWith("image/") ? "photo"
      : mime.startsWith("video/") ? "video"
      : mime.startsWith("audio/") ? "voice" : "file";
    return { ...file, kind: real, mime };
  }
  return null;
}

export function toItem(message) {
  let typed = (message.text ?? message.caption ?? "").trim();
  const isPrivate = /^private\b/i.test(typed);
  if (isPrivate) typed = typed.slice(7).replace(/^[\s:-]+/, "");

  const file = attachment(message);
  const url = firstUrl(message, typed);
  const spot = message.venue?.location ?? message.location;
  let kind = file?.kind;
  if (!kind && spot) {
    kind = "place";
    typed = [message.venue?.title, message.venue?.address, `${spot.latitude}, ${spot.longitude}`]
      .filter(Boolean).join("\n");
  }
  kind ??= !isPrivate && !url && (isMarked(message, typed) || isRequest(message)) ? "question" : url ? "link" : typed ? "text" : "other";

  const size = file?.file_size ?? 0;
  return {
    message_id: message.message_id, kind, typed, url,
    file_id: file?.file_id ?? "", file_name: file?.file_name ?? "", mime: file?.mime ?? "",
    size, album: message.media_group_id ?? "", private: isPrivate ? 1 : 0,
    issue: size > MAX_FILE ? "file is over 20 MB, so Telegram will not hand it over"
      : kind === "other" ? "a kind of message that cannot be read yet" : "",
    raw: JSON.stringify(message),
  };
}
