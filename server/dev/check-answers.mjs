// Asks the real server your own questions and checks what it finds, before and after a change of model or prompt:
//   node --env-file=../.env dev/check-answers.mjs my-questions.json
// The file is a list such as [{"question": "chasma shop?", "find": ["Lens Corner"], "not": ["SEO"], "total": 3}].
// find and not: parts of titles, note paths or links. total: how many a list must have. Both are optional.
// Keep the file outside the repository. SERVER_URL and SERVER_KEY come from .env.
import { readFileSync } from "node:fs";

export function problems({ find = [], not = [], total }, { answer, notes = [] }) {
  const text = `${answer}\n${notes.join("\n")}`.toLowerCase();
  return [...find.filter((f) => !text.includes(f.toLowerCase())).map((f) => `missing: ${f}`),
    ...not.filter((f) => text.includes(f.toLowerCase())).map((f) => `should not be there: ${f}`),
    ...(total === undefined || new RegExp(`^[^\\n]*: ${total}(,|\\n|$)`).test(answer) ? [] : [`not a list of ${total}`])];
}

if (import.meta.main) {
  const { SERVER_URL, SERVER_KEY } = process.env, file = process.argv[2];
  if (!SERVER_URL || !SERVER_KEY || !file) {
    console.error("Give a file of questions, and SERVER_URL and SERVER_KEY in the environment.");
    process.exit(2);
  }
  const given = JSON.parse(readFileSync(file, "utf8"));
  const list = given.questions ?? given;
  let good = 0;
  for (const one of list) {
    const response = await fetch(`${SERVER_URL.replace(/\/+$/, "")}/pc/ask`, { method: "POST",
      headers: { authorization: `Bearer ${SERVER_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ question: one.question }) }).catch(() => null);
    const wrong = response?.ok ? problems(one, await response.json()) : [`the server said ${response?.status ?? "nothing"}`];
    if (!wrong.length) good++;
    console.log(`${wrong.length ? "WRONG" : "ok   "} ${one.question}${wrong.map((w) => `\n      ${w}`).join("")}`);
  }
  console.log(`\n${good} of ${list.length} are right.`);
  process.exitCode = good === list.length ? 0 : 1;
}
