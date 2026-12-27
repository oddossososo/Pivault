// PiVault worker: exact Chudnovsky binary splitting + independent checks.
// Native BigInt only. All expensive work runs off the UI thread.
// Optional GMP/WebAssembly backend. If its generated assets are absent or
// unsupported, the exact JavaScript BigInt worker remains the fallback.
let wasmModulePromise = (async () => {
  try {
    importScripts("wasm/pi_resume.js");
    return await createPiResumeModule({
      noInitialRun: true,
      noExitRuntime: true,
      print: (line) => { wasmLastOutput = line; },
      printErr: (line) => { wasmLastOutput = line; }
    });
  } catch (error) {
    return null;
  }
})();
let wasmLastOutput = "";

async function readWasmFile(name) {
  if (!navigator.storage?.getDirectory) throw new Error("OPFS unavailable");
  const root = await navigator.storage.getDirectory();
  const handle = await root.getFileHandle(name);
  const file = await handle.getFile();
  return new Uint8Array(await file.arrayBuffer());
}
async function writeWasmFile(name, bytes) {
  if (!navigator.storage?.getDirectory) throw new Error("OPFS unavailable");
  const root = await navigator.storage.getDirectory();
  const handle = await root.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  await writable.write(bytes);
  await writable.close();
}
async function restoreWasmFiles(Module, m) {
  const matchesBase = (bytes) =>
    new TextDecoder().decode(bytes).slice(2).trimEnd() === m.baseDigits.slice(1);

  // Reuse the current in-memory WASM state only when it matches the page cache.
  // This also detects a user shrinking the cache below an older WASM checkpoint.
  try {
    const output = Module.FS.readFile("pi.txt");
    Module.FS.readFile("pi.checkpoint");
    if (matchesBase(output)) return true;
  } catch {}

  if (!navigator.storage?.getDirectory) return false;
  try {
    const root = await navigator.storage.getDirectory();
    const [outputHandle, checkpointHandle] = await Promise.all([
      root.getFileHandle("pivault-pi.txt"),
      root.getFileHandle("pivault-pi.checkpoint")
    ]);
    const [outputFile, checkpointFile] = await Promise.all([
      outputHandle.getFile(), checkpointHandle.getFile()
    ]);
    const output = new Uint8Array(await outputFile.arrayBuffer());
    const checkpoint = new Uint8Array(await checkpointFile.arrayBuffer());
    if (matchesBase(output)) {
      Module.FS.writeFile("pi.txt", output);
      Module.FS.writeFile("pi.checkpoint", checkpoint);
      return true;
    }
  } catch {
    // No matching OPFS checkpoint; try importing the page's current BigInt checkpoint.
  }

  const saved = m.checkpoint;
  const validBigIntCheckpoint = m.already > 0 && saved &&
    saved.piDigits === m.already &&
    saved.sqrtDigits === m.already + 32 &&
    Number.isSafeInteger(saved.terms) && saved.terms > 0 &&
    ["P","Q","T","sqrtRoot","sqrtRemainder","quotient","remainder"]
      .every(key => typeof saved[key] === "bigint");
  if (!validBigIntCheckpoint) {
    if (m.already !== 0) return false;
    for (const path of ["pi.txt", "pi.checkpoint"]) {
      try { Module.FS.unlink(path); } catch {}
    }
    return true;
  }

  const output = new TextEncoder().encode("3." + m.baseDigits.slice(1) + "\n");
  Module.FS.writeFile("pi.txt", output);
  try { Module.FS.unlink("pi.checkpoint"); } catch {}
  const args = [
    "pi.checkpoint", String(m.already), String(saved.terms),
    String(saved.P), String(saved.Q), String(saved.T),
    String(saved.sqrtRoot), String(saved.sqrtRemainder),
    String(saved.quotient), String(saved.remainder)
  ];
  const imported = Module.ccall("pi_resume_import_state", "number",
    Array(args.length).fill("string"), args);
  if (imported !== 0) throw new Error("Could not import the saved BigInt checkpoint into GMP.");
  return true;
}
async function persistWasmFiles(Module) {
  const output = Module.FS.readFile("pi.txt");
  const checkpoint = Module.FS.readFile("pi.checkpoint");
  await Promise.all([
    writeWasmFile("pivault-pi.txt", output),
    writeWasmFile("pivault-pi.checkpoint", checkpoint)
  ]);
}
async function generateWithWasm(Module, m, started) {
  self.postMessage({ type: "generation-phase", phase: "compute", totalDigits: m.totalDigits });
  const canResume = await restoreWasmFiles(Module, m);
  if (!canResume) return false;
  wasmLastOutput = "";
  try {
    Module.callMain([String(m.totalDigits), "1", "pi.txt", "pi.checkpoint"]);
  } catch (error) {
    if (!(error && (error.name === "ExitStatus" || error.status === 0)))
      throw error;
  }
  const output = new TextDecoder().decode(Module.FS.readFile("pi.txt")).trimEnd();
  const expectedPrefix = m.baseDigits === "3" ? "3." : "3." + m.baseDigits.slice(1);
  if (!output.startsWith(expectedPrefix) || output.length < m.totalDigits + 2)
    throw new Error("WASM output did not match the currently cached π prefix");
  await persistWasmFiles(Module);
  const suffix = output.slice(m.already + 2, m.totalDigits + 2);
  if (suffix.length !== m.totalDigits - m.already)
    throw new Error("WASM output length did not match the requested extension");
  self.postMessage({
    type: "generation-phase", phase: "saving", totalDigits: m.totalDigits
  });
  self.postMessage({
    type: "generated-chunk", digits: suffix, totalDigits: m.totalDigits,
    checkpoint: null, baseDigits: m.baseDigits, completedDigits: m.totalDigits
  });
  await new Promise(resolve => { resumeFrame = resolve; });
  self.postMessage({
    type: "generation-complete",
    ms: performance.now() - started,
    totalDigits: m.totalDigits,
    backend: "GMP WebAssembly"
  });
  return true;
}

const GUARD = 32;
const C3_OVER_24 = 10939058860032000n;
const A = 13591409n;
const B = 545140134n;

function isqrt(n, decimalScale) {
  if (n < 0n) throw new RangeError("Square root of a negative integer");
  if (n < 2n) return n;
  // 100.1 is still a strict upper bound for sqrt(10005), but is
  // much closer than 101. Fewer Newton divisions are needed at high precision.
  // decimalScale is a power of ten, so this initial estimate is exact.
  let x = (1001n * decimalScale) / 10n;
  for (;;) {
    const y = (x + n / x) >> 1n;
    if (y >= x) return x;
    x = y;
  }
}

// Exact common-factor reduction. Dividing P, Q and T by the same
// positive factor preserves the represented Chudnovsky ratio and recurrence.
function gcdBigInt(a, b) {
  if (a < 0n) a = -a;
  if (b < 0n) b = -b;
  while (b !== 0n) {
    const r = a % b;
    a = b;
    b = r;
  }
  return a;
}
function reduceTriple(P, Q, T, root) {
  // At the root P is not used by the final pi formula, so avoid building it.
  const g = root ? gcdBigInt(Q, T) : gcdBigInt(gcdBigInt(P, Q), T);
  if (g > 1n) {
    Q /= g;
    T /= g;
    if (!root) P /= g;
  }
  return root ? { Q, T } : { P, Q, T };
}

// Raw binary splitting does no GCD work inside the recursion. Reducing
// thousands of intermediate triples was a major CPU cost; reduce once at
// each completed range instead. Child references are dropped immediately.
function bsRaw(a, b, onLeaf, needP = true) {
  if (b - a === 1) {
    if (onLeaf) onLeaf();
    if (a === 0) return needP ? { P: 1n, Q: 1n, T: A } : { Q: 1n, T: A };
    const k = BigInt(a);
    const sixK = 6n * k;
    const P = (sixK - 5n) * (2n*k - 1n) * (sixK - 1n);
    const Q = (k*k*k) * C3_OVER_24;
    let T = P * (A + B*k);
    if (a & 1) T = -T;
    return needP ? { P, Q, T } : { Q, T };
  }

  const m = (a + b) >> 1;
  let left = bsRaw(a, m, onLeaf, true);
  let right = bsRaw(m, b, onLeaf, true);
  const Q = left.Q * right.Q;
  const T = left.T * right.Q + left.P * right.T;
  // At the top-level Chudnovsky split, P is never used by the final π
  // formula. Skip this final large-integer multiplication on that path.
  const P = needP ? left.P * right.P : undefined;
  left = null;
  right = null;
  return needP ? { P, Q, T } : { Q, T };
}
function bs(a, b, isRoot = false, onLeaf = null) {
  const raw = bsRaw(a, b, onLeaf, !isRoot);
  return reduceTriple(raw.P, raw.Q, raw.T, isRoot);
}

function chudnovskyDigits(digits) {
  if (!Number.isSafeInteger(digits) || digits < 1) throw new Error("Invalid precision");
  const terms = Math.ceil(digits / 14.1816474627) + 2;
  const { Q, T } = bs(0, terms, true);
  const scaleDigits = digits + GUARD;
  const scale = 10n ** BigInt(scaleDigits);
  const sqrt10005 = isqrt(10005n * scale * scale, scale);
  const piScaled = (426880n * sqrt10005 * Q) / T;
  const integerAtScale = piScaled / (10n ** BigInt(GUARD));
  return integerAtScale.toString().padStart(digits + 1, "0").slice(0, digits + 1);
}

// User-supplied Bellard series, evaluated independently in fixed point.
// It is used as a bounded cross-check, not as a proof of all output digits.
function bellardFixed(digits) {
  const guard = 35;
  const scale = 10n ** BigInt(digits + guard);
  let sum = 0n;
  const coeffs = [
    [-32n, 4n, 1n], [-1n, 4n, 3n], [256n, 10n, 1n],
    [-64n, 10n, 3n], [-4n, 10n, 5n], [-4n, 10n, 7n], [1n, 10n, 9n]
  ];
  for (let n = 0; n < (digits + guard) * 4; n++) {
    const pow = 1n << BigInt(6 + 10*n);
    let bracket = 0n;
    for (const [c, mul, add] of coeffs) {
      bracket += (c * scale) / (pow * (mul*BigInt(n) + add));
    }
    sum += (n & 1) ? -bracket : bracket;
    if (pow > scale * 1000n) break;
  }
  const value = sum / (10n ** BigInt(guard));
  return value.toString().padStart(digits + 1, "0").slice(0, digits + 1);
}

function bbpHexDigits(n, count) {
  const frac = (x) => x - Math.floor(x);
  function S(j) {
    let s = 0;
    for (let k = 0; k <= n; k++) {
      const d = 8*k + j;
      let r = 1;
      for (let p = 0; p < n-k; p++) r = (r * 16) % d;
      s = frac(s + r / d);
    }
    for (let k = n+1, p=1; k <= n+120; k++, p++) {
      const term = Math.pow(16, -p) / (8*k+j);
      if (term < 1e-18) break;
      s = frac(s + term);
    }
    return s;
  }
  let x = frac(4*S(1) - 2*S(4) - S(5) - S(6));
  let out = "";
  const hex = "0123456789ABCDEF";
  for (let i=0; i<count; i++) {
    x *= 16;
    const d = Math.floor(x);
    out += hex[d];
    x -= d;
  }
  return out;
}

function decimalFractionToHex(decimalDigits, count) {
  const D = BigInt(decimalDigits.length - 1);
  const den = 10n ** D;
  let rem = BigInt(decimalDigits) - 3n*den;
  const hex = "0123456789ABCDEF";
  let out = "";
  for (let i=0; i<count; i++) {
    rem *= 16n;
    const digit = rem / den;
    out += hex[Number(digit)];
    rem %= den;
  }
  return out;
}

// The worker cannot call requestAnimationFrame itself. The page sends a
// resume-frame message after its next rendered frame and after saving a stage.
let resumeFrame = null;
self.addEventListener("message", event => {
  if (event.data?.type === "resume-frame" && resumeFrame) {
    const resume = resumeFrame;
    resumeFrame = null;
    resume();
  }
});

self.onmessage = async (event) => {
  const m = event.data || {};
  try {
    if (m.type === "generate") {
      const started = performance.now();
      const wasmModule = await wasmModulePromise;
      if (wasmModule) {
        try {
          const usedWasm = await generateWithWasm(wasmModule, m, started);
          if (usedWasm) return;
        } catch (wasmError) {
          wasmModulePromise = Promise.resolve(null);
          self.postMessage({ type: "generation-phase", phase: "compute", totalDigits: m.totalDigits });
        }
      }
      const totalDigits = m.totalDigits;
      if (!Number.isSafeInteger(totalDigits) || totalDigits < 1) throw new Error("Invalid precision");
      const current = m.already;
      if (!Number.isSafeInteger(current) || current < 0 || totalDigits <= current)
        throw new Error("Invalid requested digit range");

      self.postMessage({ type: "generation-phase", phase: "compute", totalDigits });
      await new Promise(resolve => setTimeout(resolve, 0));

      let combined, baseTerms;
      const saved = m.checkpoint;
      if (saved && Number.isSafeInteger(saved.terms) && saved.terms > 0 &&
          typeof saved.P === "bigint" && typeof saved.Q === "bigint" &&
          typeof saved.T === "bigint") {
        combined = { P: saved.P, Q: saved.Q, T: saved.T };
        baseTerms = saved.terms;
      } else if (current > 0) {
        baseTerms = Math.ceil(current / 14.1816474627) + 2;
        combined = bs(0, baseTerms, false);
      } else {
        baseTerms = 0;
        combined = { P: 1n, Q: 1n, T: 0n };
      }

      const stageTarget = totalDigits;
      const stageTerms = Math.ceil(stageTarget / 14.1816474627) + 2;
      const termsUnchanged = baseTerms === stageTerms;
      if (baseTerms < stageTerms) {
        const firstNewTerm = baseTerms;
        const termsToAdd = stageTerms - firstNewTerm;
        let processedTerms = 0;
        const extra = bs(firstNewTerm, stageTerms, false, () => {
          processedTerms++;
          if (processedTerms % 16 === 0 || processedTerms === termsToAdd) {
            self.postMessage({
              type: "term-progress",
              completedTerms: firstNewTerm + processedTerms,
              totalTerms: stageTerms,
              addedTerms: termsToAdd,
              totalDigits
            });
          }
        });
        combined = {
          P: combined.P * extra.P,
          Q: combined.Q * extra.Q,
          T: combined.T * extra.Q + combined.P * extra.T
        };
        baseTerms = stageTerms;
        const progressCheckpoint = { terms: baseTerms, P: combined.P, Q: combined.Q, T: combined.T };
        self.postMessage({
          type: "checkpoint-progress",
          completedTerms: baseTerms,
          totalTerms: stageTerms,
          totalDigits: stageTarget,
          checkpoint: progressCheckpoint
        });
      }

      const scaleDigits = stageTarget + GUARD;
      const scale = 10n ** BigInt(scaleDigits);
      let sqrt10005, quotient, remainder;
      const canExtendSqrt =
        saved && saved.piDigits === current &&
        saved.sqrtDigits === current + GUARD &&
        typeof saved.sqrtRoot === "bigint";

      self.postMessage({ type: "generation-phase", phase: "sqrt", totalDigits: stageTarget });
      if (canExtendSqrt) {
        // Extend the old exact root by solving only for its small correction.
        // If oldRadicand = oldRoot^2 + oldRemainder and factor = 10^k,
        // newRoot = oldRoot*factor + t, where
        // t*(2*oldRoot*factor+t) <= oldRemainder*factor^2.
        // Since oldRemainder < 2*oldRoot+1, t < factor. This avoids
        // constructing and square-rooting the full million-digit radicand.
        const addedDigits = stageTarget - current;
        const factor = 10n ** BigInt(addedDigits);
        let oldRemainder = saved.sqrtRemainder;
        if (typeof oldRemainder !== "bigint") {
          // One-time compatibility path for checkpoints created before
          // sqrtRemainder was stored.
          const oldScale = 10n ** BigInt(current + GUARD);
          const oldRadicand = 10005n * oldScale * oldScale;
          oldRemainder = oldRadicand - saved.sqrtRoot * saved.sqrtRoot;
        }
        if (oldRemainder < 0n || oldRemainder >= 2n * saved.sqrtRoot + 1n)
          throw new Error("Saved square-root remainder is invalid");

        const baseRoot = saved.sqrtRoot * factor;
        let correction;
        let sqrtRemainder;
        if (factor < 2n * saved.sqrtRoot) {
          // Fast exact correction. Let U = oldRemainder*factor and
          // q = floor(U/(2*oldRoot)). The true correction is q or q-1.
          // The exact test q^2 <= (U - 2*oldRoot*q)*factor selects it.
          // This needs one large division, not repeated Newton divisions,
          // and avoids constructing oldRemainder*factor^2.
          const scaledOldRemainder = oldRemainder * factor;
          correction = scaledOldRemainder / (2n * saved.sqrtRoot);
          let residual = scaledOldRemainder -
            2n * saved.sqrtRoot * correction;
          if (correction * correction > residual * factor) {
            correction--;
            residual = scaledOldRemainder -
              2n * saved.sqrtRoot * correction;
          }
          sqrt10005 = baseRoot + correction;
          sqrtRemainder = residual * factor - correction * correction;
        } else {
          // For unusually large extensions, retain the general exact Newton
          // method; the one-step correction bound is not tight in this range.
          const scaledRemainder = oldRemainder * factor * factor;
          correction = factor;
          for (;;) {
            const next = (correction +
              scaledRemainder / (2n * baseRoot + correction)) >> 1n;
            if (next >= correction) break;
            correction = next;
          }
          while (correction * (2n * baseRoot + correction) > scaledRemainder)
            correction--;
          while ((correction + 1n) *
            (2n * baseRoot + correction + 1n) <= scaledRemainder)
            correction++;
          sqrt10005 = baseRoot + correction;
          sqrtRemainder = scaledRemainder -
            correction * (2n * baseRoot + correction);
        }
      } else {
        // First run or legacy checkpoint without a reusable root.
        sqrt10005 = isqrt(10005n * scale * scale, scale);
        sqrtRemainder = 10005n * scale * scale - sqrt10005 * sqrt10005;
      }

      const sameSeries = canExtendSqrt &&
        saved.Q === combined.Q && saved.T === combined.T &&
        typeof saved.quotient === "bigint" &&
        typeof saved.remainder === "bigint";

      if (sameSeries) {
        // Carry the exact quotient remainder forward instead of dividing
        // million-digit integers again. This is valid while Q/T is unchanged.
        const addedDigits = stageTarget - current;
        const factor = 10n ** BigInt(addedDigits);
        const scaledRemainder =
          saved.remainder * factor +
          426880n * combined.Q * (sqrt10005 - saved.sqrtRoot * factor);
        const extraQuotient = scaledRemainder / combined.T;
        quotient = saved.quotient * factor + extraQuotient;
        remainder = scaledRemainder % combined.T;
      } else {
        // A new Chudnovsky term changes Q/T, so refresh only the division.
        const numerator = 426880n * sqrt10005 * combined.Q;
        quotient = numerator / combined.T;
        remainder = numerator % combined.T;
      }

      const integerAtScale = quotient / (10n ** BigInt(GUARD));
      const addedDigits = stageTarget - current;
      let suffix;
      if (addedDigits <= 4096) {
        // For small extensions, convert only the new low-order decimal digits.
        // Modulo by 10^N is cheap for small N and avoids stringifying the
        // entire million-digit BigInt just to return one or a few digits.
        const suffixModulus = 10n ** BigInt(addedDigits);
        suffix = (integerAtScale % suffixModulus).toString().padStart(addedDigits, "0");
      } else {
        // Large bulk additions are better served by one sequential conversion.
        const all = integerAtScale.toString().padStart(stageTarget + 1, "0").slice(0, stageTarget + 1);
        suffix = all.slice(current + 1);
      }
      if (suffix.length !== addedDigits)
        throw new Error("Generated output length did not match the requested extension");

      const stageCheckpoint = {
        terms: baseTerms, P: combined.P, Q: combined.Q, T: combined.T,
        piDigits: stageTarget, sqrtDigits: scaleDigits, sqrtRoot: sqrt10005,
        sqrtRemainder, quotient, remainder
      };
      self.postMessage({
        type: "generated-chunk",
        digits: suffix,
        totalDigits,
        checkpoint: stageCheckpoint,
        baseDigits: m.baseDigits,
        completedDigits: stageTarget
      });
      // Wait until the page has persisted the exact checkpoint and suffix.
      await new Promise(resolve => { resumeFrame = resolve; });
      self.postMessage({ type: "generation-complete", totalDigits, ms: performance.now() - started });
    } else if (m.type === "verify") {
      const started = performance.now();
      const decimal = String(m.digits || "");
      const checkDigits = Math.min(70, decimal.length - 1);
      if (checkDigits < 20) throw new Error("Generate at least 20 decimal digits before verification.");
      const actual = decimal.slice(0, checkDigits + 1);
      const bellard = bellardFixed(checkDigits);
      const bellardMatch = actual === bellard;
      const hexCount = 8;
      const bbp = bbpHexDigits(0, hexCount);
      const converted = decimalFractionToHex(decimal.slice(0, checkDigits + 1), hexCount);
      const bbpMatch = bbp === converted;
      self.postMessage({ type: "verified", bellardMatch, bbpMatch,
        checkedDecimalDigits: checkDigits, bbp, converted,
        ms: performance.now() - started });
    }
  } catch (err) {
    self.postMessage({ type: "error", message: err && err.message ? err.message : String(err) });
  }
};
