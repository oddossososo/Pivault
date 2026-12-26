# PiVault

A dependency-free static browser app for exploring decimal digits of π.

## Run locally

Serve this directory with any static HTTP server (Web Workers generally require HTTP rather than a `file://` URL):

```bash
python3 -m http.server 8000
```

Open http://localhost:8000.

## Current browser engine

- Chudnovsky series with recursive binary splitting.
- Native JavaScript `BigInt` fixed-point arithmetic.
- Integer Newton square root and guard digits for decimal truncation.
- Computation runs in `pi-worker.js`, separate from the UI.
- No fixed 5,000-digit cap; requests are limited to 1,000,000 new digits per batch as a browser-safety guard.
- Cache uses localStorage with IndexedDB fallback.
- Search supports whitespace normalization, all matches, previous/next navigation, highlighting, and decimal-point-excluded positions.
- Independent Bellard fixed-point cross-check and BBP leading-hexadecimal spot-check.

## Important limitations

This remains a browser prototype, not a trillion-digit computation service. Extending the decimal prefix recomputes the requested prefix with BigInt binary splitting, so later extensions become more expensive. Browser memory, CPU time, storage quotas and device stability impose practical limits even though the old 5,000-digit cap is gone.

The verification button performs useful independent implementation checks on a limited prefix. It is not a formal proof that every generated digit is correct. The BBP check compares leading hexadecimal digits derived independently; it does not claim to verify the hexadecimal position corresponding to the decimal tail.

The dedicated record-scale C++20 design is in [docs/HPC-ARCHITECTURE.md](docs/HPC-ARCHITECTURE.md). That architecture is a design document, not an implemented backend.

## Hosting

The app is static and can be hosted on GitHub Pages or any static file host. Keep `index.html`, `app.js`, and `pi-worker.js` at the same site path.
