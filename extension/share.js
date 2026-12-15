// QuietSync: links and wording for sharing (the stats card and invite links).
// Loaded by background.js, watch.html and stats.html, and by the tests.

// Where someone without QuietSync goes to get it: the relay's install page
// (relay/worker.js, GET /get), with step-by-step instructions. Change this to
// the Chrome Web Store listing once it's published.
const QS_INSTALL_URL = "https://quietsync-relay.qs-watch.workers.dev/get";

// Invite links. The room code goes after "#", which browsers never send to any
// server, so the page's host never learns it. The page is served by the relay
// (relay/worker.js, GET /join), and the extension's invite.js content script
// runs there to hand the code over.
const QS_INVITE_ORIGIN = "https://quietsync-relay.qs-watch.workers.dev";
const QS_INVITE_PATH = "/join";

// Ad stats people choose to send (stats page): the relay's /stats.
const QS_STATS_URL = `${QS_INVITE_ORIGIN}/stats`;
// Names the relay accepts; anything else is left out of what's sent.
const QS_STATS_SERVICES = ["Netflix", "YouTube", "Hulu", "HBO Max", "Prime Video"];

// What "Send my stats" sends: this month's and last month's counts, the
// version, and a random install id so each install counts once. Nothing else.
function qsStatsPayload(stats, id, version, now = new Date()) {
  const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  const keys = [key(now), key(new Date(now.getFullYear(), now.getMonth() - 1, 1))];
  const months = {};
  for (const k of keys) {
    const m = stats && stats.months && stats.months[k];
    if (!m && k !== keys[0]) continue;
    const services = {};
    let breaks = 0;
    for (const [name, n] of Object.entries((m && m.services) || {})) {
      if (QS_STATS_SERVICES.includes(name) && Number.isInteger(n) && n > 0) {
        services[name] = n;
        breaks += n;
      }
    }
    const seconds = Math.min(Math.max(0, Math.round((m && m.seconds) || 0)), breaks * 15 * 60);
    months[k] = { breaks, seconds, services };
  }
  return { id, v: version, months };
}

function qsInviteLink(code) {
  return `${QS_INVITE_ORIGIN}${QS_INVITE_PATH}#${code}`;
}

// The room code in an invite link, or "" if it isn't one.
function qsCodeFromInvite(link) {
  let url;
  try {
    url = new URL(link);
  } catch {
    return "";
  }
  if (url.origin !== QS_INVITE_ORIGIN || url.pathname !== QS_INVITE_PATH) return "";
  const code = qsNormalizeCode(url.hash.slice(1));
  return qsValidCode(code) ? code : "";
}

function qsIsInvitePage(link) {
  try {
    const url = new URL(link);
    return url.origin === QS_INVITE_ORIGIN && url.pathname === QS_INVITE_PATH;
  } catch {
    return false;
  }
}

// The message for inviting someone who hasn't used QuietSync, with no room.
function qsGetInviteText() {
  return `I use QuietSync in Chrome: it mutes the ads on Netflix and other streaming sites, and we can watch the same show together from two computers. Free, and no tracking. Get it here: ${QS_INSTALL_URL}`;
}

// 6420 -> "1 h 47 min", 95 -> "1 min 35 s", 40 -> "40 s".
function qsFormatDuration(seconds) {
  seconds = Math.max(0, Math.round(seconds));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h) return m ? `${h} h ${m} min` : `${h} h`;
  if (m) return s ? `${m} min ${s} s` : `${m} min`;
  return `${s} s`;
}

// Totals for a period from the stored stats (see background.js recordAdBreak).
// period: "YYYY-MM" for one month, or "all".
function qsStatsTotals(stats, period) {
  const months = (stats && stats.months) || {};
  const keys = period === "all" ? Object.keys(months) : [period];
  const total = { breaks: 0, seconds: 0, services: {} };
  for (const k of keys) {
    const m = months[k];
    if (!m) continue;
    total.breaks += m.breaks || 0;
    total.seconds += m.seconds || 0;
    for (const [name, n] of Object.entries(m.services || {})) total.services[name] = (total.services[name] || 0) + n;
  }
  return total;
}

// The line that goes with a shared card.
function qsShareText(total, periodLabel) {
  const breaks = `${total.breaks} ad break${total.breaks === 1 ? "" : "s"}`;
  return `QuietSync muted ${breaks} for me ${periodLabel}: ${qsFormatDuration(total.seconds)} of quiet. ${QS_INSTALL_URL}`;
}

if (typeof module !== "undefined") {
  const { qsNormalizeCode: n, qsValidCode: v } = require("./protocol.js");
  globalThis.qsNormalizeCode ||= n;
  globalThis.qsValidCode ||= v;
  module.exports = {
    QS_INSTALL_URL, QS_INVITE_ORIGIN, QS_STATS_URL, QS_STATS_SERVICES, qsStatsPayload, QS_INVITE_PATH, qsInviteLink, qsCodeFromInvite, qsIsInvitePage,
    qsFormatDuration, qsStatsTotals, qsShareText, qsGetInviteText,
  };
}
