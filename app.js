const $ = id => document.getElementById(id);
const STORE = "pivault-chudnovsky-v2";
const DB_NAME = "pivault-cache", DB_STORE = "digits";
let digits = "3", worker, busy = false, matches = [], matchIndex = -1, lastQuery = "";
let pendingStarted = 0;

function openDB() {
  return new Promise((resolve, reject) => {
    if (!("indexedDB" in window)) return reject(new Error("IndexedDB unavailable"));
    let settled = false;
    const finish = (fn, value) => {
      if (settled) {
        if (value && typeof value.close === "function") value.close();
        return;
      }
      settled = true;
      clearTimeout(timeout);
      fn(value);
    };
    const timeout = setTimeout(() => finish(reject, new Error("IndexedDB open timed out")), 2500);
    let req;
    try { req = indexedDB.open(DB_NAME, 1); }
    catch (error) { finish(reject, error); return; }
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(DB_STORE)) req.result.createObjectStore(DB_STORE);
    };
    req.onsuccess = () => finish(resolve, req.result);
    req.onerror = () => finish(reject, req.error || new Error("IndexedDB could not be opened"));
    req.onblocked = () => finish(reject, new Error("IndexedDB is blocked by another tab"));
  });
}
function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })
  ]).finally(() => clearTimeout(timer));
}
async function readIndexedCache() {
  const db = await openDB();
  try {
    return await withTimeout(new Promise((resolve, reject) => {
      let tx;
      try { tx = db.transaction(DB_STORE, "readonly"); }
      catch (error) { reject(error); return; }
      const request = tx.objectStore(DB_STORE).get("digits");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Cache read failed"));
      tx.onabort = () => reject(tx.error || new Error("Cache read was aborted"));
    }), 4000, "IndexedDB read timed out");
  } finally { db.close(); }
}
async function loadCache() {
  let local = "3", indexed = "3";
  try {
    const saved = localStorage.getItem(STORE);
    if (typeof saved === "string" && /^3[0-9]*$/.test(saved)) local = saved;
  } catch {}
  try {
    const value = await readIndexedCache();
    if (typeof value === "string" && /^3[0-9]*$/.test(value)) indexed = value;
  } catch {}
  return indexed.length > local.length ? indexed : local;
}
async function writeIndexedCache(value) {
  const db = await openDB();
  try {
    await withTimeout(new Promise((resolve, reject) => {
      let tx;
      try {
        tx = db.transaction(DB_STORE, "readwrite");
        tx.objectStore(DB_STORE).put(value, "digits");
      } catch (error) { reject(error); return; }
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error("Cache write failed"));
      tx.onabort = () => reject(tx.error || new Error("Cache write was aborted"));
    }), 6000, "IndexedDB write timed out");
  } finally { db.close(); }
}
async function saveCache() {
  let localSaved = false, indexedSaved = false;
  try { localStorage.setItem(STORE, digits); localSaved = true; } catch {}
  try { await writeIndexedCache(digits); indexedSaved = true; } catch {}
  if (indexedSaved && localSaved) return "localStorage + IndexedDB";
  if (indexedSaved) return "IndexedDB";
  if (localSaved) return "localStorage";
  return "memory only (browser storage unavailable or full)";
}
function setStatus(text) { $("status").textContent = text; }
function setBusy(value) {
  busy = value;
  document.querySelectorAll("button").forEach(b => {
    b.disabled = value;
  });
}
function bytesFor(text) { return new Blob([text]).size; }
function formatBytes(n) {
  if (n < 1024) return n + " B";
  const units = ["KB","MB","GB","TB","PB","PiB"];
  let v=n, i=-1; do { v/=1024; i++; } while(v>=1024 && i<units.length-1);
  return v.toFixed(2)+" "+units[i];
}
function render() {
  $("count").textContent = (digits.length-1).toLocaleString();
  $("position").textContent = digits.length > 1 ? "1–"+(digits.length-1).toLocaleString() : "—";
  $("storage").textContent = formatBytes(bytesFor(digits));
  $("pib").textContent = (bytesFor(digits)/Math.pow(1024,5)).toExponential(2)+" PiB";
  const output = $("digits");
  output.replaceChildren();
  // Keep the displayed number continuous, but append it in 250-character
  // pieces so the browser does not need one enormous text-node operation.
  for (let start = 0; start < digits.length; start += 250) {
    output.appendChild(document.createTextNode(digits.slice(start, start + 250)));
  }
}
function getWorker() {
  if (worker) return worker;
  worker = new Worker("pi-worker.js");
  worker.onmessage = async ({data:m}) => {
    if (m.type === "generated") {
      digits += m.digits;
      const storage = await saveCache();
      render();
      setBusy(false);
      setStatus(`Generated ${m.digits.length.toLocaleString()} digits in ${m.ms.toFixed(0)} ms. Cache: ${storage}.`);
      if (lastQuery) runSearch(true);
    } else if (m.type === "verified") {
      setBusy(false);
      const good = m.bellardMatch && m.bbpMatch;
      $("verifyBadge").textContent = good ? "✓ Checks passed" : "⚠ Mismatch";
      $("verifyBadge").className = good ? "badge good" : "badge bad";
      $("verifyResult").textContent =
        `Bellard: ${m.bellardMatch ? "match" : "MISMATCH"} (${m.checkedDecimalDigits} decimal digits). BBP leading hex: ${m.bbp}; converted: ${m.converted}; ${m.bbpMatch ? "match" : "MISMATCH"}. ${m.ms.toFixed(0)} ms.`;
    } else if (m.type === "error") {
      setBusy(false); setStatus(m.message); $("verifyResult").textContent = m.message;
    }
  };
  worker.onerror = () => { setBusy(false); setStatus("Worker failed. Refresh and try again."); };
  return worker;
}
function generate(amount) {
  if (busy) return;
  const n = Number(amount);
  if (!Number.isSafeInteger(n) || n < 1 || n > 1000000) {
    setStatus("Choose a batch from 1 to 1,000,000 digits.");
    return;
  }
  const already = digits.length - 1, totalDigits = already + n;
  pendingStarted = performance.now();
  setBusy(true);
  setStatus(`Calculating ${totalDigits.toLocaleString()} total decimal digits with Chudnovsky binary splitting…`);
  getWorker().postMessage({type:"generate", totalDigits, already});
}
document.querySelectorAll("[data-add]").forEach(button =>
  button.addEventListener("click", () => generate(Number(button.dataset.add))));
$("customGenerate").addEventListener("click", () => generate($("batchSize").value));
$("copyDigits").addEventListener("click", async () => {
  const value = digits;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(value);
    } else {
      const area = document.createElement("textarea");
      area.value = value;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      const copied = document.execCommand("copy");
      area.remove();
      if (!copied) throw new Error("Clipboard access was blocked");
    }
    setStatus(`Copied ${(value.length - 1).toLocaleString()} decimal digits of π.`);
  } catch {
    setStatus("Could not copy automatically. Check clipboard permissions and try again.");
  }
});
$("batchSize").addEventListener("keydown", e => { if(e.key==="Enter") generate($("batchSize").value); });
$("verify").addEventListener("click", () => {
  if (busy) return;
  setBusy(true); $("verifyBadge").textContent="Checking…";
  $("verifyBadge").className="badge";
  $("verifyResult").textContent="Running independent checks in the worker…";
  getWorker().postMessage({type:"verify", digits});
});
function normalizeQuery(raw) {
  const q=raw.replace(/\s+/g,"");
  if (q.startsWith("3.")) return q.slice(2);
  return q;
}
function runSearch(reset=true) {
  const q=normalizeQuery($("needle").value);
  if (!q || !/^\d+$/.test(q)) {
    $("result").textContent="Enter a non-empty sequence containing only digits 0–9 (optionally starting with 3.).";
    return;
  }
  if (reset || q!==lastQuery) { matches=[]; matchIndex=-1; lastQuery=q; }
  if (!matches.length) {
    let from=0, at;
    while ((at=digits.indexOf(q, from)) !== -1) { matches.push(at); from=at+1; }
  }
  if (!matches.length) {
    $("result").textContent=`No match in ${(digits.length-1).toLocaleString()} generated decimal digits.`;
    $("moreSearch").hidden=false;
    $("moreSearch").onclick=()=>generate(Math.max(1000, Number($("batchSize").value)||1000));
    return;
  }
  $("moreSearch").hidden=true;
  matchIndex=0; showMatch();
}
function showMatch() {
  const at=matches[matchIndex], q=lastQuery;
  const position=at===0 ? "integer digit 3" : at;
  $("result").textContent=`Match ${matchIndex+1} of ${matches.length} · decimal position ${position} (3. excluded; first digit after decimal is position 1).`;
  const start=Math.max(0, at-80), end=Math.min(digits.length, at+q.length+120);
  $("digits").replaceChildren();
  $("digits").append(document.createTextNode(digits.slice(0,start)));
  const mark=document.createElement("mark");
  mark.textContent=digits.slice(at,at+q.length);
  $("digits").append(mark, document.createTextNode(digits.slice(at+q.length,end)));
  mark.scrollIntoView({behavior:"smooth",block:"center",inline:"nearest"});
}
$("find").addEventListener("click",()=>runSearch(true));
$("needle").addEventListener("keydown",e=>{if(e.key==="Enter")runSearch(true);});
$("next").addEventListener("click",()=>{if(matches.length){matchIndex=(matchIndex+1)%matches.length;showMatch();}});
$("previous").addEventListener("click",()=>{if(matches.length){matchIndex=(matchIndex-1+matches.length)%matches.length;showMatch();}});
(async()=>{digits=await loadCache();render();setStatus(`Loaded ${(digits.length-1).toLocaleString()} cached decimal digits.`);})();
