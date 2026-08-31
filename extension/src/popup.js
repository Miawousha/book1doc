"use strict";

const DEFAULTS = { sector: "public", age: "", horizon: 180, reason: "" };
const $ = id => document.getElementById(id);

(async () => {
  const s = { ...DEFAULTS, ...(await chrome.storage.sync.get(DEFAULTS).catch(() => ({}))) };
  $("sector").value = s.sector ?? "";
  $("age").value = s.age ?? "";
  $("horizon").value = s.horizon ?? 180;
  $("reason").value = s.reason ?? "";
})();

$("save").addEventListener("click", async () => {
  const horizon = Math.max(7, Math.min(400, Number($("horizon").value) || 180));
  await chrome.storage.sync.set({
    sector: $("sector").value,
    age: $("age").value,
    horizon,
    reason: $("reason").value.trim(),
  });
  $("horizon").value = horizon;
  $("saved").classList.add("on");
  setTimeout(() => $("saved").classList.remove("on"), 1800);
});
