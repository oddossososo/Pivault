# PiVault

A static browser app for exploring decimal digits of π, plus a separate native GMP engine for larger calculations.

## Browser app

Serve this directory with any static HTTP server (Web Workers generally require HTTP rather than a `file://` URL):

```bash
python3 -m http.server 8000
```

Open http://localhost:8000.

The browser worker uses Chudnovsky binary splitting with JavaScript BigInt. It can reuse a saved split checkpoint and extend the exact square root from its saved remainder. Browser memory, CPU time, and storage quotas remain practical limits. **Do not use the browser tab as the 100-million-digit compute environment.**

## Large calculations

For large runs, use the separate native GMP engine in [hpc/README.md](hpc/README.md). The resumable executable stores a durable calculation checkpoint and appends only the newly calculated decimal suffix. It is still an in-memory GMP engine, not an out-of-core or record-scale service. A 100-million-digit run needs a suitably provisioned desktop/server and a benchmark at smaller sizes first.

## Verification and limitations

The browser verification button performs useful independent implementation checks on a limited prefix. It is not a formal proof that every generated digit is correct. The native smoke test checks a known prefix and compares resumed output with a fresh calculation; this is a regression test, not a formal proof of every digit.

## Hosting

The web app is static and can be hosted on GitHub Pages or any static file host. Keep `index.html`, `app.js`, and `pi-worker.js` at the same site path.
