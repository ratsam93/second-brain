// The free AIs that can stand in when Cloudflare's does not answer, and that do all the work of a server without
// Cloudflare. In the order in which they are asked. Each is off until its key is in .env and with the server:
// `node server/ai-key.mjs`. To add one, add it here, and to .env.example and SETUP.md.
//
// base: its address, spoken to in the way of OpenAI. words, sees, hears: the models for text, pictures and voice notes,
// with their settings, several if each has a limit of its own. check: what tells whether a key is right, if not the
// list of models. lists: false if that list does not name every model. brain/doctor.py reads this file too, so each one begins on a line of its own.
export const PROVIDERS = [
  { name: "Groq", key: "GROQ_API_KEY", base: "https://api.groq.com/openai/v1", get: "https://console.groq.com/keys",
    about: "answers, photos and voice notes. Keeps nothing by default and does not train on it.",
    words: [{ model: "openai/gpt-oss-120b", reasoning_effort: "low", max_completion_tokens: 2000 },
      { model: "qwen/qwen3.8-27b", reasoning_effort: "none", max_completion_tokens: 1500 }],
    sees: { model: "qwen/qwen3.8-27b", reasoning_effort: "none", max_completion_tokens: 1500 },
    hears: { model: "whisper-large-v3-turbo" } },
  { name: "Z.ai", key: "ZAI_API_KEY", base: "https://api.z.ai/api/paas/v4", get: "https://z.ai/manage-apikey/apikey-list",
    about: "answers and photos. A Chinese company; it says that it handles this in Singapore and does not train on it.", lists: false,
    words: { model: "glm-4.7-flash", thinking: { type: "disabled" }, max_tokens: 3000 },
    sees: { model: "glm-4.6v-flash", thinking: { type: "disabled" }, max_tokens: 1500 } },
  // It passes a request on to others, and is told to leave out those that may keep it. Its free models for photos run at
  // Google, so with that rule none is left for them.
  { name: "OpenRouter", key: "OPENROUTER_API_KEY", base: "https://openrouter.ai/api/v1", get: "https://openrouter.ai/settings/keys",
    about: "answers, up to 50 a day. Passes them on to other companies, only to those that say they keep nothing.",
    check: "https://openrouter.ai/api/v1/key", lists: false,
    words: { model: "z-ai/glm-5.3:free", provider: { data_collection: "deny" }, reasoning: { effort: "low" }, max_tokens: 4000 } },
  // The last one, because of what Google does with it.
  { name: "Google Gemini", key: "GEMINI_API_KEY", base: "https://generativelanguage.googleapis.com/v1beta/openai", get: "https://aistudio.google.com/api-keys",
    about: "answers and photos. CAREFUL: Google uses what it gets for free to improve its products, and people there may read it.",
    words: { model: "gemini-3.5-flash-lite", reasoning_effort: "minimal" },
    sees: { model: "gemini-3.5-flash-lite", reasoning_effort: "minimal" } },
];

// The settings without any of their keys, for people who did not agree to them.
export const without = (env) => ({ ...env, ...Object.fromEntries(PROVIDERS.map((p) => [p.key, ""])) });
