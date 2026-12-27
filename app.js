const $ = id => document.getElementById(id);
const STORE = "pivault-chudnovsky-v2";
const CLOUD_URL = "https://amudwycmatppwjgyhxwx.supabase.co/functions/v1/pi-cloud";
const CLOUD_API_KEY = "sb_publishable_iCVJEA_Gv4RT1denBafvfQ_XrC8G6Sp";
const CLOUD_ANON_JWT = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImFtdWR3eWNtYXRwcHdqZ3loeHd4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTgyNzU1MTAsImV4cCI6MjExMzg1MTUxMH0.eQ0OmSUHPS-ADXVHPmbtkJV-HmU-zX7Z1cwybWAfjxA";
const DB_NAME = "pivault-cache", DB_STORE = "digits";
let digits = "3", worker, busy = false, matches = [], matchIndex = -1, lastQuery = "", checkpoint = null;
let pendingStarted = 0, pendingAmount = 0;
let cacheRevision = 0;
let cloudSaveQueue = Promise.resolve();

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

// PI19LE01: 32-byte header followed by little-endian uint64 base-10^19 chunks.
// The decimal point is metadata (integerDigits); chunks contain digits only.
const PI19_MAGIC = "PI19LE01";
const PI19_BASE = 10000000000000000000n;
function packPi19(decimalDigits) {
  if (typeof decimalDigits !== "string" || !/^3[0-9]*$/.test(decimalDigits))
    throw new Error("Invalid π digit sequence");
  const count = Math.ceil(decimalDigits.length / 19);
  const firstDigits = decimalDigits.length % 19 || 19;
  const bytes = new ArrayBuffer(32 + count * 8);
  const view = new DataView(bytes);
  for (let i = 0; i < 8; i++) view.setUint8(i, PI19_MAGIC.charCodeAt(i));
  view.setBigUint64(8, BigInt(count), true);
  view.setBigUint64(16, BigInt(firstDigits), true);
  view.setBigUint64(24, 1n, true);
  let offset = 32, at = 0;
  for (let i = 0; i < count; i++) {
    const width = i === 0 ? firstDigits : 19;
    const value = BigInt(decimalDigits.slice(at, at + width));
    if (value >= PI19_BASE) throw new Error("Decimal chunk overflow");
    view.setBigUint64(offset, value, true);
    offset += 8;
    at += width;
  }
  return bytes;
}
function unpackPi19(bytes) {
  if (!(bytes instanceof ArrayBuffer) || bytes.byteLength < 40)
    throw new Error("Invalid packed cache");
  const view = new DataView(bytes);
  for (let i = 0; i < 8; i++)
    if (view.getUint8(i) !== PI19_MAGIC.charCodeAt(i))
      throw new Error("Unknown packed cache format");
  const count = Number(view.getBigUint64(8, true));
  const firstDigits = Number(view.getBigUint64(16, true));
  const integerDigits = Number(view.getBigUint64(24, true));
  if (!Number.isSafeInteger(count) || count < 1 || firstDigits < 1 ||
      firstDigits > 19 || integerDigits !== 1 ||
      bytes.byteLength !== 32 + count * 8)
    throw new Error("Corrupt packed cache header");
  const total = firstDigits + (count - 1) * 19;
  if (!Number.isSafeInteger(total)) throw new Error("Cache is too large for this browser");
  const parts = new Array(count);
  let offset = 32;
  for (let i = 0; i < count; i++) {
    const width = i === 0 ? firstDigits : 19;
    const value = view.getBigUint64(offset, true);
    if (value >= PI19_BASE) throw new Error("Corrupt decimal chunk");
    parts[i] = value.toString().padStart(width, "0");
    offset += 8;
  }
  const result = parts.join("");
  if (result.length !== total || !/^3[0-9]*$/.test(result))
    throw new Error("Packed cache validation failed");
  return result;
}
async function readIndexedCache() {
  const db = await openDB();
  try {
    const packed = await withTimeout(new Promise((resolve, reject) => {
      let tx;
      try { tx = db.transaction(DB_STORE, "readonly"); }
      catch (error) { reject(error); return; }
      const request = tx.objectStore(DB_STORE).get("pi19");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Packed cache read failed"));
      tx.onabort = () => reject(tx.error || new Error("Packed cache read aborted"));
    }), 8000, "Packed cache read timed out");
    if (packed instanceof ArrayBuffer)
      return { digits: unpackPi19(packed), packed: true };
    // Compatibility with the previous plain-string IndexedDB cache.
    if (typeof packed === "string" && /^3[0-9]*$/.test(packed))
      return { digits: packed, packed: false };
    const legacy = await new Promise((resolve, reject) => {
      let tx;
      try { tx = db.transaction(DB_STORE, "readonly"); }
      catch (error) { reject(error); return; }
      const request = tx.objectStore(DB_STORE).get("digits");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Legacy cache read failed"));
      tx.onabort = () => reject(tx.error || new Error("Legacy cache read aborted"));
    });
    return {
      digits: typeof legacy === "string" && /^3[0-9]*$/.test(legacy) ? legacy : "3",
      packed: false
    };
  } finally { db.close(); }
}
async function readSplitCheckpoint() {
  const db = await openDB();
  try {
    return await withTimeout(new Promise((resolve, reject) => {
      let tx;
      try { tx = db.transaction(DB_STORE, "readonly"); }
      catch (error) { reject(error); return; }
      const request = tx.objectStore(DB_STORE).get("split-checkpoint");
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error || new Error("Checkpoint read failed"));
      tx.onabort = () => reject(tx.error || new Error("Checkpoint read aborted"));
    }), 8000, "Checkpoint read timed out");
  } finally { db.close(); }
}
async function writeSplitCheckpoint(value) {
  const db = await openDB();
  try {
    await withTimeout(new Promise((resolve, reject) => {
      let tx;
      try {
        tx = db.transaction(DB_STORE, "readwrite");
        tx.objectStore(DB_STORE).put(value, "split-checkpoint");
      } catch (error) { reject(error); return; }
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error("Checkpoint write failed"));
      tx.onabort = () => reject(tx.error || new Error("Checkpoint write aborted"));
    }), 12000, "Checkpoint write timed out");
  } finally { db.close(); }
}
async function loadCache() {
  let base = "3";
  try {
    const cached = await readIndexedCache();
    base = cached.digits;
    if (cached.digits.length > 1 && !cached.packed) {
      try { await writeIndexedCache(cached.digits); } catch {}
    }
  } catch {}
  // Recover completed generation chunks after a tab/browser interruption.
  try {
    const db = await openDB();
    try {
      const recovered = await withTimeout(new Promise((resolve, reject) => {
        const tx = db.transaction(DB_STORE, "readonly");
        const store = tx.objectStore(DB_STORE);
        const baseReq = store.get("generation-base");
        const keysReq = store.getAllKeys();
        const valuesReq = store.getAll();
        tx.oncomplete = () => {
          const savedBase = baseReq.result;
          if (typeof savedBase !== "string" || !/^3[0-9]*$/.test(savedBase)) {
            resolve(null); return;
          }
          const chunks = [];
          for (let i = 0; i < keysReq.result.length; i++) {
            const key = keysReq.result[i];
            if (typeof key === "string" && key.startsWith("pi-chunk-")) {
              chunks.push([Number(key.slice(9)), valuesReq.result[i]]);
            }
          }
          chunks.sort((a,b) => a[0]-b[0]);
          let value = savedBase;
          for (const [offset, chunk] of chunks) {
            if (offset !== value.length || typeof chunk !== "string" || !/^\d+$/.test(chunk)) break;
            value += chunk;
          }
          resolve(value);
        };
        tx.onerror = () => reject(tx.error || new Error("Chunk recovery failed"));
        tx.onabort = () => reject(tx.error || new Error("Chunk recovery aborted"));
      }), 12000, "Chunk recovery timed out");
      if (typeof recovered === "string" && recovered.length >= base.length) base = recovered;
    } finally { db.close(); }
  } catch {}
  // One-time migration from the old localStorage string cache.
  if (base === "3") {
    try {
      const legacy = localStorage.getItem(STORE);
      if (typeof legacy === "string" && /^3[0-9]*$/.test(legacy)) {
        try { await writeIndexedCache(legacy); localStorage.removeItem(STORE); } catch {}
        return legacy;
      }
    } catch {}
  }
  return base;
}
async function persistGenerationChunk(baseDigits, start, chunk, savedCheckpoint) {
  const db = await openDB();
  try {
    await withTimeout(new Promise((resolve, reject) => {
      let tx;
      try {
        tx = db.transaction(DB_STORE, "readwrite");
        const store = tx.objectStore(DB_STORE);
        const baseReq = store.get("generation-base");
        baseReq.onsuccess = () => {
          if (baseReq.result === undefined) store.put(baseDigits, "generation-base");
        };
        store.put(chunk, "pi-chunk-" + String(start).padStart(12, "0"));
        if (savedCheckpoint) store.put(savedCheckpoint, "split-checkpoint");
      } catch (error) { reject(error); return; }
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error("Incremental chunk save failed"));
      tx.onabort = () => reject(tx.error || new Error("Incremental chunk save aborted"));
    }), 15000, "Incremental chunk save timed out");
  } finally { db.close(); }
}
async function clearGenerationChunks() {
  const db = await openDB();
  try {
    await withTimeout(new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, "readwrite");
      const store = tx.objectStore(DB_STORE);
      const keys = store.getAllKeys();
      keys.onsuccess = () => {
        for (const key of keys.result) {
          if (key === "generation-base" || (typeof key === "string" && key.startsWith("pi-chunk-")))
            store.delete(key);
        }
      };
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error("Chunk cleanup failed"));
      tx.onabort = () => reject(tx.error || new Error("Chunk cleanup aborted"));
    }), 15000, "Chunk cleanup timed out");
  } finally { db.close(); }
}
async function writeIndexedCache(value) {
  const packed = packPi19(value);
  const db = await openDB();
  try {
    await withTimeout(new Promise((resolve, reject) => {
      let tx;
      try {
        tx = db.transaction(DB_STORE, "readwrite");
        const store = tx.objectStore(DB_STORE);
        store.put(packed, "pi19");
        store.delete("digits"); // Remove the older uncompressed IndexedDB copy.
      } catch (error) { reject(error); return; }
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error("Packed cache write failed"));
      tx.onabort = () => reject(tx.error || new Error("Packed cache write aborted"));
    }), 12000, "Packed cache write timed out");
  } finally { db.close(); }
}
async function uploadCloudBackup(packed) {
  const response = await fetch(`${CLOUD_URL}?backup=1`, {
    method: "POST",
    headers: {
      "apikey": CLOUD_API_KEY,
      "Authorization": `Bearer ${CLOUD_ANON_JWT}`,
      "Content-Type": "application/octet-stream"
    },
    body: packed
  });
  const result = await response.json();
  if (!response.ok || result.saved !== true)
    throw new Error(result.error || `Cloud save failed (${response.status})`);
  return result;
}
async function restoreCloudBackup() {
  const response = await fetch(`${CLOUD_URL}?backup=1`, {
    headers: {"apikey": CLOUD_API_KEY, "Authorization": `Bearer ${CLOUD_ANON_JWT}`}
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Cloud restore failed (${response.status})`);
  const packed = await response.arrayBuffer();
  const restored = unpackPi19(packed);
  await writeIndexedCache(restored);
  return restored;
}
async function saveCache() {
  const snapshot = digits;
  const revision = ++cacheRevision;
  const packed = packPi19(snapshot);
  await writeIndexedCache(snapshot);
  try { localStorage.removeItem(STORE); } catch {}
  cloudSaveQueue = cloudSaveQueue.catch(() => {}).then(() => uploadCloudBackup(packed));
  cloudSaveQueue.then(result => {
    if (revision === cacheRevision)
      setStatus(`Packed IndexedDB; cloud saved (${formatBytes(result.bytes)}).`);
  }).catch(error => {
    if (revision === cacheRevision)
      setStatus(`Packed IndexedDB; cloud save failed: ${error?.message || String(error)}.`);
  });
  return "packed IndexedDB; cloud upload queued";
}
async function clearLocalCache() {
  const db = await openDB();
  try {
    await withTimeout(new Promise((resolve, reject) => {
      let tx;
      try {
        tx = db.transaction(DB_STORE, "readwrite");
        const store = tx.objectStore(DB_STORE);
        store.clear();
        store.put(packPi19("31"), "pi19");
        store.put(null, "split-checkpoint");
      } catch (error) { reject(error); return; }
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error("Cache clear failed"));
      tx.onabort = () => reject(tx.error || new Error("Cache clear aborted"));
    }), 12000, "Cache clear timed out");
  } finally { db.close(); }
  try { localStorage.removeItem(STORE); } catch {}
}
async function resetPiCache() {
  if (busy) return;
  if (!window.confirm("Clear all generated π digits and reset the local and cloud caches to 1 decimal digit (3.1)?")) return;
  setBusy(true);
  cacheRevision++;
  digits = "31";
  checkpoint = null;
  matches = [];
  matchIndex = -1;
  lastQuery = "";
  render();
  setStatus("Clearing local cache and replacing the cloud backup…");
  try {
    await clearLocalCache();
    const packed = packPi19("31");
    cloudSaveQueue = cloudSaveQueue.catch(() => {}).then(() => uploadCloudBackup(packed));
    await cloudSaveQueue;
    setStatus("Cache cleared. Local and Sydney cloud backups now contain exactly 3.1.");
  } catch (error) {
    setStatus("Local cache is reset to 3.1, but cloud reset failed: " + (error?.message || String(error)));
  } finally { setBusy(false); }
}
async function setTotalDigits(target) {
  if (busy) return;
  const raw = String(target ?? "").trim();
  const desired = raw === "" ? NaN : Number(raw);
  if (!Number.isSafeInteger(desired) || desired < 0) {
    setStatus("Enter a non-negative whole number within JavaScript's safe integer range.");
    return;
  }
  const current = digits.length - 1;
  const difference = desired - current;
  if (difference === 0) {
    setStatus(`Already at ${current.toLocaleString()} decimal digits.`);
    return;
  }
  if (difference > 0) {
    generate(difference);
    return;
  }
  setBusy(true);
  try {
    digits = digits.slice(0, desired + 1);
    checkpoint = null;
    matches = [];
    matchIndex = -1;
    lastQuery = "";
    render();
    await clearSplitCheckpoint();
    await writeIndexedCache(digits);
    await clearGenerationChunks();
    try { localStorage.removeItem(STORE); } catch {}
    const packed = packPi19(digits);
    cloudSaveQueue = cloudSaveQueue.catch(() => {}).then(() => uploadCloudBackup(packed));
    await cloudSaveQueue;
    setStatus(`Set to ${desired.toLocaleString()} decimal digits. Local and cloud caches updated.`);
  } catch (error) {
    setStatus("Digits changed in this tab, but saving failed: " + (error?.message || String(error)));
  } finally { setBusy(false); }
}
async function clearSplitCheckpoint() {
  const db = await openDB();
  try {
    await withTimeout(new Promise((resolve, reject) => {
      let tx;
      try {
        tx = db.transaction(DB_STORE, "readwrite");
        tx.objectStore(DB_STORE).delete("split-checkpoint");
      } catch (error) { reject(error); return; }
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error("Checkpoint clear failed"));
      tx.onabort = () => reject(tx.error || new Error("Checkpoint clear aborted"));
    }), 12000, "Checkpoint clear timed out");
  } finally { db.close(); }
}
function adjustDigits(amount) {
  const n = Number(amount);
  if (!Number.isSafeInteger(n) || n === 0) {
    setStatus("Enter a non-zero whole-number adjustment within JavaScript's safe integer range.");
    return;
  }
  if (n > 0) generate(n);
  else setTotalDigits(Math.max(0, digits.length - 1 + n));
}
function setStatus(text) { $("status").textContent = text; }
function setBusy(value) {
  busy = value;
  document.querySelectorAll("button").forEach(b => {
    b.disabled = value;
  });
}
function bytesFor(text) { return 32 + Math.ceil(text.length / 19) * 8; }
function formatBytes(n) {
  // Always report the exact byte count; show the binary-scaled equivalent too.
  const bytes = Math.max(0, Math.trunc(n));
  if (bytes < 1024) return bytes.toLocaleString() + (bytes === 1 ? " byte" : " bytes");
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB", "EiB"];
  let value = bytes, index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index++;
  }
  return bytes.toLocaleString() + " bytes (" + value.toFixed(2) + " " + units[index] + ")";
}
function render() {
  $("count").textContent = (digits.length-1).toLocaleString();
  $("position").textContent = digits.length > 1 ? "1–"+(digits.length-1).toLocaleString() : "—";
  $("storage").textContent = formatBytes(bytesFor(digits));
  $("pib").textContent = (bytesFor(digits)/Math.pow(1024,5)).toExponential(2)+" PiB";
  const output = $("digits");
  output.replaceChildren();
  // The compact cache stores digits only; show π in normal decimal notation.
  output.appendChild(document.createTextNode("3."));
  // One text node avoids thousands of tiny DOM nodes on large prefixes.
  if (digits.length > 1) output.appendChild(document.createTextNode(digits.slice(1)));
}
function getWorker() {
  if (worker) return worker;
  worker = new Worker("pi-worker.js");
  let chunkSaveQueue = Promise.resolve();
  let checkpointSaveQueue = Promise.resolve();
  worker.onmessage = async ({data:m}) => {
    if (m.type === "term-progress") {
      const termLine = $("termProgress");
      if (termLine) termLine.textContent = `TERMS ${m.completedTerms.toLocaleString()} / ${m.totalTerms.toLocaleString()} · ${m.addedTerms.toLocaleString()} new terms`;
    } else if (m.type === "checkpoint-progress") {
      // Keep the newest checkpoint in memory; it is persisted atomically with
      // the corresponding output chunk, avoiding a duplicate IndexedDB write.
      checkpoint = m.checkpoint;
      setStatus(`Combined all ${m.totalTerms.toLocaleString()} Chudnovsky terms; finalising π precision…`);
    } else if (m.type === "generation-phase") {
      if (m.phase === "compute")
        setStatus(`Computing ${m.totalDigits.toLocaleString()} digits with Chudnovsky binary splitting; reusing the saved checkpoint…`);
      else if (m.phase === "sqrt")
        setStatus(`Extending the exact square root to ${m.totalDigits.toLocaleString()} digits using the saved remainder…`);
      else if (m.phase === "saving")
        setStatus("Calculation complete. Streaming and saving digit chunks locally…");
    } else if (m.type === "generated-chunk") {
      const start = digits.length;
      digits += m.digits;
      checkpoint = m.checkpoint || checkpoint;
      // Do not rebuild a potentially multi-million-character DOM text node
      // after every stage. The worker runs off-thread; update only lightweight
      // progress text until the final render.
      setStatus(`Saving stage… ${(digits.length-1).toLocaleString()} / ${m.totalDigits.toLocaleString()} digits (${Math.floor(100*(digits.length-1)/m.totalDigits)}%).`);
      const baseSnapshot = m.baseDigits;
      chunkSaveQueue = chunkSaveQueue.then(() =>
        persistGenerationChunk(baseSnapshot, start, m.digits, m.checkpoint)
      ).catch(error => {
        setStatus("Generation continues, but incremental save failed: " + (error?.message || String(error)));
      }).then(() => new Promise(resolve => {
        requestAnimationFrame(() => {
          worker.postMessage({ type: "resume-frame" });
          resolve();
        });
      }));
    } else if (m.type === "generation-complete") {
      await checkpointSaveQueue;
      await chunkSaveQueue;
      let storage = "local cache save failed";
      try {
        storage = await saveCache();
        await clearGenerationChunks();
      } catch (error) { storage += ": " + (error?.message || String(error)); }
      render();
      setBusy(false);
      const elapsedSeconds = Math.max((performance.now() - pendingStarted) / 1000, 0.001);
      const digitsPerSecond = Math.round(pendingAmount / elapsedSeconds);
      $("speed").textContent = digitsPerSecond.toLocaleString() + " digits/s";
      setStatus(`Generated ${(digits.length-1).toLocaleString()} decimal digits. Worker compute: ${m.ms.toFixed(0)} ms; end-to-end: ${elapsedSeconds.toFixed(2)} s (${digitsPerSecond.toLocaleString()} digits/s). Checkpoint reused and incremental progress saved. ${storage}.`);
      if (lastQuery) runSearch(true);
    } else if (m.type === "generated") {
      digits += m.digits;
      checkpoint = m.checkpoint || checkpoint;
      let storage = "local cache save failed";
      try { storage = await saveCache(); } catch (error) { storage += ": " + (error?.message || String(error)); }
      render(); setBusy(false);
      setStatus(`Generated ${m.digits.length.toLocaleString()} new digits. ${storage}.`);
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
  if (!Number.isSafeInteger(n) || n < 1 || !Number.isSafeInteger((digits.length - 1) + n)) {
    setStatus("Choose a positive addition that keeps the total within JavaScript's safe integer range.");
    return;
  }
  const already = digits.length - 1, totalDigits = already + n;
  pendingStarted = performance.now();
  pendingAmount = n;
  setBusy(true);
  setStatus(`Adding ${n.toLocaleString()} digits: ${already.toLocaleString()} → ${totalDigits.toLocaleString()} total. Calculating with Chudnovsky…`);
  getWorker().postMessage({type:"generate", totalDigits, already, checkpoint, baseDigits:digits});
}
document.querySelectorAll("[data-add]").forEach(button =>
  button.addEventListener("click", () => generate(Number(button.dataset.add))));
$("customGenerate").addEventListener("click", () => adjustDigits($("batchSize").value));
$("setDigits").addEventListener("click", () => setTotalDigits($("targetDigits").value));
$("clearCache").addEventListener("click", resetPiCache);
$("copyDigits").addEventListener("click", async () => {
  const value = digits[0] + "." + digits.slice(1);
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
$("exportPacked").addEventListener("click", () => {
  try {
    const packed = packPi19(digits);
    const blob = new Blob([packed], {type: "application/octet-stream"});
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "pi_digits.pi19";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus(`Exported compact PI19LE01 file: ${formatBytes(packed.byteLength)}.`);
  } catch (error) {
    setStatus("Packed export failed: " + (error?.message || String(error)));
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
    $("result").textContent=`No match found in ${(digits.length-1).toLocaleString()} decimal digits of π (3. excluded).`;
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
  $("result").textContent=`Match ${matchIndex+1} of ${matches.length} · starts at π digit #${position} · searched ${(digits.length-1).toLocaleString()} decimal digits · match length ${q.length.toLocaleString()} digits.`;
  const start=Math.max(0, at-80), end=Math.min(digits.length, at+q.length+120);
  const displaySlice = (from, to) => {
    if (from >= to) return "";
    if (from === 0) return digits.slice(0, 1) + "." + digits.slice(1, to);
    if (from === 1) return "." + digits.slice(1, to);
    return digits.slice(from, to);
  };
  $("digits").replaceChildren();
  $("digits").append(document.createTextNode(displaySlice(start, at)));
  const mark=document.createElement("mark");
  mark.textContent=digits.slice(at,at+q.length);
  $("digits").append(mark, document.createTextNode(displaySlice(at+q.length,end)));
  mark.scrollIntoView({behavior:"smooth",block:"center",inline:"nearest"});
}
$("find").addEventListener("click",()=>runSearch(true));
$("needle").addEventListener("keydown",e=>{if(e.key==="Enter")runSearch(true);});
$("next").addEventListener("click",()=>{if(matches.length){matchIndex=(matchIndex+1)%matches.length;showMatch();}});
$("previous").addEventListener("click",()=>{if(matches.length){matchIndex=(matchIndex-1+matches.length)%matches.length;showMatch();}});
async function syncCloudBackup() {
  const response = await fetch(`${CLOUD_URL}?backup=meta`, {
    headers: {"apikey": CLOUD_API_KEY, "Authorization": `Bearer ${CLOUD_ANON_JWT}`}
  });
  if (response.status === 404) {
    if (digits.length > 1) {
      await uploadCloudBackup(packPi19(digits));
      return "uploaded existing local cache to cloud";
    }
    return "no cloud backup yet";
  }
  if (!response.ok) throw new Error(`Cloud metadata request failed (${response.status})`);
  const meta = await response.json();
  const localCount = digits.length - 1;
  if (Number.isSafeInteger(meta.digits) && meta.digits > localCount) {
    const restored = await restoreCloudBackup();
    if (!restored || restored.length - 1 !== meta.digits)
      throw new Error("Cloud backup size did not match its metadata");
    digits = restored;
    return "restored newer cloud backup";
  }
  if (localCount > (Number(meta.digits) || 0)) {
    const saved = await uploadCloudBackup(packPi19(digits));
    return `uploaded local cache to cloud (${formatBytes(saved.bytes)})`;
  }
  return "cloud backup is up to date";
}
(async()=>{
  digits = await loadCache();
  checkpoint = await readSplitCheckpoint().catch(() => null);
  let cloudNote = "";
  try { cloudNote = " · " + await syncCloudBackup(); }
  catch (error) { cloudNote = " · cloud sync unavailable: " + (error?.message || String(error)); }
  render();
  setStatus(`Loaded ${(digits.length-1).toLocaleString()} cached decimal digits${checkpoint ? " and a reusable calculation checkpoint" : ""}${cloudNote}.`);
})();
