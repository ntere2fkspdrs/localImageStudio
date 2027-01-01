/**
 * The Mac app runs in a sandbox set up by mac/image-studio.sh. In there macOS refuses to open other programs and to read
 * files outside the app's own folders, so the few things that need either are asked of the launcher, which only answers
 * to fixed requests. Outside the sandbox nothing here does anything.
 */
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { open, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const PICK_TIMEOUT_MS = 10 * 60_000;
const TYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };

export function readBox(env = process.env) {
  const { IMAGE_STUDIO_ASKS: asks, IMAGE_STUDIO_INBOX: inbox } = env;
  return asks && inbox ? { asks, inbox } : null;
}

/** One line for the launcher. Fails at once when the launcher is not listening. */
async function ask(box, line) {
  const pipe = await open(box.asks, constants.O_WRONLY | constants.O_NONBLOCK);
  try { await pipe.write(line + "\n"); } finally { await pipe.close(); }
}

export function isFalLink(url) {
  return /^https:\/\/fal\.ai\/[A-Za-z0-9/_-]*$/.test(url);
}

/** Sends links and folders through the launcher, and says so when something cannot be opened. */
export function routeThroughBox(box, { shell, clipboard, dialog, generatedDir }) {
  if (!box) return;
  const explain = (message, detail) => dialog.showMessageBox({ type: "info", title: "Image Studio", message, detail });
  shell.openExternal = async (url) => {
    if (isFalLink(url)) return ask(box, "link " + url);
    clipboard.writeText(url);
    return explain("Link copied", `For your safety Image Studio cannot open other programs. Paste this into your browser:\n\n${url}`);
  };
  shell.openPath = async (path) => {
    if (path === generatedDir()) await ask(box, "show images");
    else await explain("Image Studio cannot open folders", `You can find this one in Finder with Go > Go to Folder:\n\n${path}`);
    return "";
  };
}

/** The Mac's own file dialog, shown by the launcher. Null outside the sandbox, where the page can ask for files itself. */
export async function pickImages(box, { sleep = (ms) => new Promise((r) => setTimeout(r, ms)), timeoutMs = PICK_TIMEOUT_MS } = {}) {
  if (!box) return null;
  const id = randomBytes(8).toString("hex"), folder = join(box.inbox, id), until = Date.now() + timeoutMs;
  await ask(box, "pick " + id);
  for (;;) {
    const names = await readdir(folder).catch(() => null);
    if (names) {
      const images = names.sort().filter((name) => TYPES[name.split(".").pop().toLowerCase()]);
      return Promise.all(images.map(async (name) => ({ name: name.slice(3), type: TYPES[name.split(".").pop().toLowerCase()], data: new Uint8Array(await readFile(join(folder, name))) })));
    }
    if (Date.now() > until) return [];
    await sleep(250);
  }
}
