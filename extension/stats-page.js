// The ad-free stats page (toolbar icon's right-click menu > "Your ad-free stats…").
// Draws a shareable card from chrome.storage.local "stats" (see background.js).

const $ = (id) => document.getElementById(id);
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function monthKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

// The periods offered: this month, last month, all time.
function periods(stats) {
  const now = new Date();
  const last = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const since = stats && stats.since ? new Date(`${stats.since}T00:00:00`) : now;
  const sinceLabel = `${MONTHS[since.getMonth()].slice(0, 3)} ${since.getDate()}, ${since.getFullYear()}`;
  return [
    { value: monthKey(now), label: "This month", phrase: `in ${MONTHS[now.getMonth()]}`, heading: `${MONTHS[now.getMonth()]} ${now.getFullYear()}` },
    { value: monthKey(last), label: "Last month", phrase: `in ${MONTHS[last.getMonth()]}`, heading: `${MONTHS[last.getMonth()]} ${last.getFullYear()}` },
    { value: "all", label: "All time", phrase: `since ${sinceLabel}`, heading: `Since ${sinceLabel}` },
  ];
}

// Sending counts (see background.js sendStats): off unless you click or tick.
async function showSent() {
  const { statsAutoSend, statsLastSent } = await chrome.storage.local.get({ statsAutoSend: false, statsLastSent: 0 });
  $("auto-send").checked = statsAutoSend;
  $("sent").textContent = statsLastSent ? `Last sent ${new Date(statsLastSent).toLocaleString()}.` : "Never sent.";
}
$("send-stats").addEventListener("click", async () => {
  $("send-stats").disabled = true;
  $("sent").textContent = "Sending…";
  const result = await chrome.runtime.sendMessage({ type: "send-stats" });
  $("send-stats").disabled = false;
  if (result && result.ok) {
    await showSent();
    $("sent").textContent = `Sent. Thank you! ${$("sent").textContent}`;
  } else {
    $("sent").textContent = (result && result.error) || "Couldn't send.";
  }
});
$("auto-send").addEventListener("change", async () => {
  await chrome.storage.local.set({ statsAutoSend: $("auto-send").checked });
  if ($("auto-send").checked) chrome.runtime.sendMessage({ type: "auto-send-stats" });
  showSent();
});
showSent();

function draw(total, period) {
  const c = $("card").getContext("2d");
  const W = 1080;
  const font = (weight, size) => `${weight} ${size}px -apple-system, system-ui, "Segoe UI", sans-serif`;
  const grad = c.createLinearGradient(0, 0, W, W);
  grad.addColorStop(0, "#16213e");
  grad.addColorStop(1, "#0f3460");
  c.fillStyle = grad;
  c.fillRect(0, 0, W, W);

  c.textAlign = "left";
  c.fillStyle = "#e94560";
  c.font = font(700, 44);
  c.fillText("QuietSync", 90, 150);
  c.fillStyle = "#c9d1e3";
  c.font = font(500, 40);
  c.fillText(period.heading, 90, 210);

  c.fillStyle = "#ffffff";
  c.font = font(800, 260);
  c.fillText(String(total.breaks), 80, 500);
  c.font = font(600, 64);
  c.fillText(`ad break${total.breaks === 1 ? "" : "s"} muted`, 90, 590);

  c.fillStyle = "#e94560";
  c.font = font(700, 72);
  c.fillText(qsFormatDuration(total.seconds), 90, 730);
  c.fillStyle = "#c9d1e3";
  c.font = font(500, 48);
  c.fillText("of quiet", 90, 795);

  // Per service, as text (no logos).
  const services = Object.entries(total.services).sort((a, b) => b[1] - a[1]).slice(0, 4);
  if (services.length > 1) {
    c.font = font(500, 34);
    c.fillText(services.map(([name, n]) => `${name} ${n}`).join("  ·  "), 90, 880);
  }

  c.fillStyle = "#8a94ad";
  c.font = font(500, 30);
  c.fillText(QS_INSTALL_URL.replace(/^https:\/\//, ""), 90, 990);
}

let current = null; // { total, period }

async function render() {
  const { stats } = await chrome.storage.local.get({ stats: null });
  const list = periods(stats);
  const select = $("period");
  if (!select.options.length) {
    for (const p of list) select.add(new Option(p.label, p.value));
  }
  const period = list.find((p) => p.value === select.value) || list[0];
  const total = qsStatsTotals(stats, period.value);
  current = { total, period };
  $("empty").hidden = total.breaks > 0;
  for (const id of ["copy-image", "save", "copy-text"]) $(id).disabled = total.breaks === 0;
  $("text").textContent = total.breaks ? qsShareText(total, period.phrase) : "";
  draw(total, period);
}

function flash(text) {
  $("done").textContent = text;
  setTimeout(() => ($("done").textContent = ""), 1500);
}

const cardBlob = () => new Promise((resolve) => $("card").toBlob(resolve, "image/png"));

$("period").addEventListener("change", render);
$("copy-image").addEventListener("click", async () => {
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": cardBlob() })]);
    flash("Copied. Paste it into a message or post.");
  } catch {
    flash("Couldn't copy the image. Try Save image.");
  }
});
$("save").addEventListener("click", async () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(await cardBlob());
  a.download = `quietsync-${current.period.value}.png`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
});
$("copy-text").addEventListener("click", async () => {
  await navigator.clipboard.writeText(qsShareText(current.total, current.period.phrase));
  flash("Copied.");
});
chrome.storage.onChanged.addListener((changes, area) => area === "local" && changes.stats && render());
render();
