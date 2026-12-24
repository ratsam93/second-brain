// Talking to Telegram.

export async function telegram(env, method, body) {
  const file = body instanceof FormData;
  const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST", signal: AbortSignal.timeout(file ? 120_000 : 30_000), ...(!file && { headers: { "content-type": "application/json" } }),
    body: file ? body : JSON.stringify(body),
  });
  const data = await response.json();
  if (!data.ok) throw new Error(`Telegram refused ${method}`);
  return data.result;
}

export async function openAtTelegram(env, fileId) {
  const { file_path } = await telegram(env, "getFile", { file_id: fileId });
  const response = await fetch(
    `https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${file_path}`, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error("Telegram did not send the file");
  return response;
}

// Telegram takes 4096 characters in one message, so a longer text becomes several. Buttons go below the last,
// and that one is returned.
export async function sendMessage(env, user, { text, ...extra }) {
  let rest = text;
  while (rest.length > 4000) {
    const end = [rest.lastIndexOf("\n", 4000), rest.lastIndexOf(" ", 4000), 4000].find((at) => at > 0);
    await telegram(env, "sendMessage", { chat_id: user, text: rest.slice(0, end).toWellFormed() });
    rest = rest.slice(end).replace(/^\s/, "");
  }
  return telegram(env, "sendMessage", { chat_id: user, ...extra, text: rest.toWellFormed() });
}

// Telegram refuses this for a second or late press. That must not make it send the press again and again.
export const tellTelegram = (env, method, body) => telegram(env, method, body)
  .catch(() => console.log(`${method} was refused`));

export const markup = (rows) => ({ reply_markup: { inline_keyboard: rows } });

// Telegram shows "typing" for five seconds at a time.
export function whileTyping(env, user, work) {
  const show = () => tellTelegram(env, "sendChatAction", { chat_id: user, action: "typing" });
  show();
  const timer = setInterval(show, 4500);
  return work().finally(() => clearInterval(timer));
}
