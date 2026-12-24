// Loaded into every Node.js of the trial by NODE_OPTIONS. Sends what is meant for Telegram to the stand-in in install.py.
// The program itself knows nothing of this.
const real = globalThis.fetch;
globalThis.fetch = (url, options) => real(typeof url === "string"
  ? url.replace(/^https:\/\/api\.telegram\.org\//, `http://127.0.0.1:${process.env.TRIAL_TELEGRAM}/`) : url, options);
