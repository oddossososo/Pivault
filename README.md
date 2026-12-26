# PiVault

A static, browser-based prototype for exploring decimal digits of π.

## Run locally

Serve this directory with any static HTTP server (the page uses a Web Worker, so opening `index.html` directly as a `file://` URL may block it).

For example:

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000.

## Current prototype

- Generates decimal digits sequentially in a background Web Worker.
- Generates 250 digits per request.
- Saves generated digits in browser `localStorage`.
- Searches digit sequences within the digits already generated on that browser.
- Includes a clear-cache control.
- Prototype cap: 5,000 digits after the decimal point.

## Important limits

This is a working starter, not a trillion-digit π service. The current spigot algorithm is intended only for a small demonstration range. It cannot jump directly to an arbitrary decimal position, and searching only checks the locally generated range. Reaching hundreds of trillions of decimal digits requires major algorithm and compute infrastructure; generating on demand reduces stored data but does not remove the computation cost.

## HPC architecture

The record-scale C++20 computing blueprint is documented in [docs/HPC-ARCHITECTURE.md](docs/HPC-ARCHITECTURE.md). It covers Chudnovsky binary splitting, multiplication backends, out-of-core storage, checkpoint recovery, and independent verification. It is a design plan, not an implemented or running trillion-digit engine.

## Deploy

The repository is a static site and can be hosted with GitHub Pages or another static host. Publish the repository root as the site directory.
