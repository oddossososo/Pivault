# PiVault

A static browser app for exploring decimal digits of π, plus a separate native GMP engine for larger calculations.

## Browser app

Serve this directory with any static HTTP server (Web Workers generally require HTTP rather than a `file://` URL):

```bash
python3 -m http.server 8000
```

Open http://localhost:8000.

The browser worker prefers the GMP/WebAssembly build when the Pages workflow has produced it, and falls back to the original JavaScript BigInt implementation if WASM is unavailable. The WASM worker stores its resumable GMP checkpoint and decimal output in Origin Private File System (OPFS), while the visible app continues to use its existing packed IndexedDB cache and `.pi19` export. Browser memory, CPU time, and storage quotas remain practical limits. This is a faster browser backend, not an out-of-core engine; **do not treat a browser tab as a guaranteed 100-million-digit compute environment.**

## Large calculations

For large runs, use the separate native GMP engine in [hpc/README.md](hpc/README.md). The resumable executable stores a durable calculation checkpoint and appends only the newly calculated decimal suffix. It is still an in-memory GMP engine, not an out-of-core or record-scale service. A 100-million-digit run needs a suitably provisioned desktop/server and a benchmark at smaller sizes first.

## Verification and limitations

The browser verification button performs useful independent implementation checks on a limited prefix. It is not a formal proof that every generated digit is correct. The native smoke test checks a known prefix and compares resumed output with a fresh calculation; this is a regression test, not a formal proof of every digit.

## Hosting

The web app is static. GitHub Pages builds `wasm/pi_resume.js` and `wasm/pi_resume.wasm` with Emscripten and GMP before deployment. If those assets are missing, the JavaScript BigInt worker remains available. Keep `index.html`, `app.js`, `pi-worker.js`, and the generated `wasm/` directory at the same site path.
