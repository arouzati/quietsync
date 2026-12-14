// QuietSync: runs only on the invite page (QS_INVITE_ORIGIN + QS_INVITE_PATH in
// share.js). Hands the room code from the link to the extension, which opens
// the Watch together page and asks before joining. The page itself tells people
// without QuietSync how to get it; with QuietSync, this swaps that for a note.

(() => {
  const code = qsCodeFromInvite(location.href);
  const note = document.getElementById("installed");
  const install = document.getElementById("install");
  if (install) install.hidden = true;
  if (note) {
    note.hidden = false;
    note.textContent = code
      ? "QuietSync opened Watch together in a new tab. Check the code matches what your partner sent, then click Join."
      : "This invite link is missing its room code. Ask your partner to copy the link again.";
  }
  if (code) chrome.runtime.sendMessage({ type: "invite", code }).catch(() => {});
})();
