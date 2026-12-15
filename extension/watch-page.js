// The Watch together page (opened from the toolbar icon's right-click menu).
// It only edits chrome.storage.local; background.js connects to the relay.

const $ = (id) => document.getElementById(id);
// Room codes and relay checks come from protocol.js (loaded first).

function describe(status, room) {
  if (!room) return "Not in a room.";
  switch (status.state) {
    case "connected":
      return status.partners > 0
        ? "Connected. Your partner is here."
        : "Connected. Waiting for your partner to join.";
    case "connecting":
      return status.error || "Connecting to the relay…";
    case "error":
      return status.error;
    default:
      return "Not connected.";
  }
}

async function render() {
  const s = await chrome.storage.local.get({ relayUrl: "", room: "", watchStatus: { state: "off", partners: 0 } });
  if (document.activeElement !== $("relay")) $("relay").value = s.relayUrl;
  if (s.relayUrl) $("advanced").open = true;
  $("out").hidden = !!s.room;
  $("in").hidden = !s.room;
  $("room").textContent = s.room;
  // Invite links always use the built-in relay, so offer only the code with a custom one.
  $("copy-link").hidden = !!s.relayUrl;
  $("status").textContent = describe(s.watchStatus, s.room);
}

async function enter(code) {
  // Empty means the built-in relay (background.js DEFAULT_RELAY_URL).
  const relayUrl = $("relay").value.trim();
  if (relayUrl && !qsRelayUrlAllowed(relayUrl)) {
    $("status").textContent = "A custom relay address starts with wss://. Leave it empty to use the built-in relay.";
    return;
  }
  code = qsNormalizeCode(code);
  if (!qsValidCode(code)) {
    $("status").textContent = "Room codes are 8 to 16 letters or digits. Ask your partner to check theirs.";
    return;
  }
  await chrome.storage.local.set({ relayUrl, room: code });
}

$("relay").addEventListener("change", () => chrome.storage.local.set({ relayUrl: $("relay").value.trim() }));
$("start").addEventListener("click", () => enter(qsNewCode()));
$("join").addEventListener("click", () => enter($("code").value));
$("code").addEventListener("keydown", (e) => e.key === "Enter" && enter($("code").value));
async function copy(button, text, label) {
  await navigator.clipboard.writeText(text);
  button.textContent = "Copied";
  setTimeout(() => (button.textContent = label), 1500);
}
$("copy").addEventListener("click", () => copy($("copy"), $("room").textContent, "Copy code"));
$("copy-get").addEventListener("click", () => copy($("copy-get"), qsGetInviteText(), "Copy invite to get QuietSync"));
$("copy-link").addEventListener("click", () => copy($("copy-link"), qsInviteLink($("room").textContent), "Copy invite link"));

// Pilot log (debug logging only), kept by background.js in chrome.storage.session.
async function sessionLogText() {
  const { pilotLog = [] } = await chrome.storage.session.get({ pilotLog: [] });
  const { debug } = await chrome.storage.local.get({ debug: false });
  const head = [
    `QuietSync ${chrome.runtime.getManifest().version} session log, copied ${new Date().toISOString()}`,
    `Debug logging is ${debug ? "on" : "off"}. ${pilotLog.length} entries.`,
    "Times are this computer's clock. Delays to the partner include any difference between the two computers' clocks.",
    "",
  ];
  const lines = pilotLog.map((e) => {
    const { at, event, ...rest } = e;
    return `${new Date(at).toISOString()} ${event} ${JSON.stringify(rest)}`;
  });
  return [...head, ...lines].join("\n");
}
$("copy-log").addEventListener("click", async () => copy($("copy-log"), await sessionLogText(), "Copy session log"));

// Opened from an invite link (background.js adds #join=<code>): ask first, since
// joining lets whoever is in that room play and pause your show.
let invitedCode = "";
function showInvite() {
  const m = /^#join=([A-Za-z0-9]{8,16})$/.exec(location.hash);
  history.replaceState(null, "", location.pathname); // a reload shouldn't ask again
  if (!m) return;
  invitedCode = qsNormalizeCode(m[1]);
  $("invited").hidden = false;
  $("invited-code").textContent = invitedCode;
  chrome.storage.local.get({ room: "" }).then(({ room }) => {
    if (room === invitedCode) {
      $("invited").hidden = true;
    } else if (room) {
      $("invited-hint").textContent = "You're in another room now. Joining this one leaves it.";
    }
  });
}
$("accept").addEventListener("click", async () => {
  $("invited").hidden = true;
  // An invite always means QuietSync's built-in relay.
  $("relay").value = "";
  await enter(invitedCode);
});
$("decline").addEventListener("click", () => ($("invited").hidden = true));
showInvite();
$("leave").addEventListener("click", () => chrome.storage.local.set({ room: "" }));
chrome.storage.onChanged.addListener(render);
render();
