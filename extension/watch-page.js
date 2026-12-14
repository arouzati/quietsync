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
$("copy").addEventListener("click", async () => {
  await navigator.clipboard.writeText($("room").textContent);
  $("copy").textContent = "Copied";
  setTimeout(() => ($("copy").textContent = "Copy code"), 1500);
});
$("leave").addEventListener("click", () => chrome.storage.local.set({ room: "" }));
chrome.storage.onChanged.addListener(render);
render();
