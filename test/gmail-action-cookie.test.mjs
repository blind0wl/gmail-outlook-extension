import test from "node:test";
import assert from "node:assert/strict";
import { clearGmailSessionCache, gmailReadSession, gmailSession } from "../src/providers/mail-actions.js";

const ACCOUNT = "reader@example.com";
const BASE = "https://mail.google.com/mail/u/1/";

// Gmail serves the signed-in page to a background fetch without setting
// GMAIL_AT; only loading Gmail in a tab creates the cookie.
function browser({ tabSetsCookie = true, hasCookie = false, userOpensTab = false, onRecheck } = {}) {
  const events = [];
  const open = new Set();
  const listeners = new Set();
  let cookie = hasCookie ? { value: "action-token" } : null;
  globalThis.fetch = async (url) => {
    const slot = /\/u\/(\d+)\//.exec(url)[1];
    const feed = url.endsWith("/feed/atom");
    events.push(feed ? `feed ${slot}` : `page ${slot}`);
    if (feed && events.includes("page 1")) cookie = onRecheck?.cookie ?? cookie;
    const owner = feed && events.includes("page 1") && onRecheck?.owner ? onRecheck.owner
      : slot === "1" ? ACCOUNT : "other@example.com";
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
        // The user looks at the tab, then goes back to another one.
        if (userOpensTab) setTimeout(() => {
          for (const tabId of [7, 1]) for (const listener of listeners) listener({ tabId });
        }, 5);
        return { id: 7 };
      },
      onActivated: {
        addListener(listener) { listeners.add(listener); },
        removeListener(listener) { listeners.delete(listener); },
      },
      async remove(id) { open.delete(id); },
    },
  };
  return { events, open, listeners };
}

test("a missing Gmail action cookie is created by a background tab that is then closed", async () => {
  const { events, open } = browser();
  const session = await gmailSession(ACCOUNT);
  assert.equal(session.csrf, "action-token");
  assert.equal(open.size, 0);
  assert.deepEqual(events.slice(events.indexOf("tab")), ["tab", "feed 1"]);
});

test("the slot changing account while the tab loads stops the action", async () => {
  browser({ onRecheck: { owner: "other@example.com" } });
  await assert.rejects(gmailSession(ACCOUNT), { code: "sign-in" });
});

test("the action uses the cookie as it stands after the ownership check", async () => {
  browser({ onRecheck: { cookie: { value: "rotated-token" } } });
  assert.equal((await gmailSession(ACCOUNT)).csrf, "rotated-token");
});

test("a recovery tab the user switched to stays open, even after they leave it", async () => {
  const { open, listeners } = browser({ userOpensTab: true });
  assert.equal((await gmailSession(ACCOUNT)).csrf, "action-token");
  assert.equal(open.size, 1);
  assert.equal(listeners.size, 0);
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

test("a tab that never yields the cookie is closed, reports sign-in and is not retried at once", async (t) => {
  const { events, open } = browser({ tabSetsCookie: false });
  const realNow = Date.now;
  t.after(() => { Date.now = realNow; });
  let now = realNow();
  Date.now = () => (now += 5_000);
  await assert.rejects(gmailSession(ACCOUNT), { code: "sign-in" });
  await assert.rejects(gmailSession(ACCOUNT), { code: "sign-in" });
  assert.equal(events.filter((event) => event === "tab").length, 1);
  now += 5 * 60_000;
  await assert.rejects(gmailSession(ACCOUNT), { code: "sign-in" });
  assert.equal(events.filter((event) => event === "tab").length, 2);
  assert.equal(open.size, 0);
});
