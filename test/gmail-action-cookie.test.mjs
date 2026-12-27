import test from "node:test";
import assert from "node:assert/strict";
import { clearGmailSessionCache, gmailReadSession, gmailSession } from "../src/providers/mail-actions.js";

const ACCOUNT = "reader@example.com";
const BASE = "https://mail.google.com/mail/u/1/";

// Gmail serves the signed-in page to a background fetch without setting
// GMAIL_AT; only loading Gmail in a tab creates the cookie.
function browser({ tabSetsCookie = true, hasCookie = false } = {}) {
  const events = [];
  const open = new Set();
  let cookie = hasCookie ? { value: "action-token" } : null;
  globalThis.fetch = async (url) => {
    const slot = /\/u\/(\d+)\//.exec(url)[1];
    const feed = url.endsWith("/feed/atom");
    events.push(feed ? `feed ${slot}` : `page ${slot}`);
    const owner = slot === "1" ? ACCOUNT : "other@example.com";
    const text = feed
      ? `<feed><title>Gmail - Inbox for ${owner}</title><fullcount>0</fullcount></feed>`
      : '<script>var GM_ID_KEY = "session-key";</script>';
    return { ok: true, status: 200, async text() { return text; } };
  };
  globalThis.chrome = {
    cookies: { async get({ name, url }) { return name === "GMAIL_AT" && url === BASE ? cookie : null; } },
    tabs: {
      async create(options) {
        events.push("tab");
        assert.deepEqual(options, { url: BASE, active: false });
        open.add(7);
        if (tabSetsCookie) setTimeout(() => { cookie = { value: "action-token" }; }, 10);
        return { id: 7 };
      },
      async remove(id) { open.delete(id); },
    },
  };
  return { events, open };
}

test("a missing Gmail action cookie is created by a background tab that is then closed", async () => {
  const { events, open } = browser();
  const session = await gmailSession(ACCOUNT);
  assert.equal(session.csrf, "action-token");
  assert.equal(open.size, 0);
  // Ownership is still verified after the tab, right before any write.
  assert.deepEqual(events.slice(events.indexOf("tab")), ["tab", "feed 1"]);
});

test("an existing action cookie opens no tab", async () => {
  const { events } = browser({ hasCookie: true });
  assert.equal((await gmailSession(ACCOUNT)).csrf, "action-token");
  assert.equal(events.includes("tab"), false);
});

test("reading a message needs neither the action cookie nor a tab", async () => {
  const { events } = browser();
  clearGmailSessionCache();
  assert.equal((await gmailReadSession(ACCOUNT)).key, "session-key");
  assert.equal(events.includes("tab"), false);
});

test("a tab that never yields the cookie is closed and reports sign-in", async (t) => {
  const { open } = browser({ tabSetsCookie: false });
  const realNow = Date.now;
  t.after(() => { Date.now = realNow; });
  let now = realNow();
  Date.now = () => (now += 5_000);
  await assert.rejects(gmailSession(ACCOUNT), { code: "sign-in" });
  assert.equal(open.size, 0);
});
