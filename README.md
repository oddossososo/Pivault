# PiVault

A static browser app for exploring decimal digits of π, with a separate native GMP engine for larger calculations.

## Browser app

Serve this directory with any static HTTP server (Web Workers generally require HTTP rather than a `file://` URL):

```bash
python3 -m http.server 8000
```

Open http://localhost:8000. The browser engine uses Chudnovsky binary splitting and JavaScript `BigInt` in a Web Worker. Browser memory, CPU time, storage quotas and device stability still impose practical limits.

## Native GMP engine

The native engine uses GMP's optimized arbitrary-precision integer arithmetic and balanced Chudnovsky binary splitting. It is separate from the static GitHub Pages app; it does not run inside the browser.

### Build on Ubuntu/Debian

```bash
sudo apt-get update
sudo apt-get install -y g++ libgmp-dev
g++ -O3 -march=native -flto -DNDEBUG -std=c++20 tools/pi_gmp.cpp -lgmpxx -lgmp -o pivault-pi
```

### Calculate digits

```bash
./pivault-pi --digits 1000000 --output pi.txt
```

The program reports term progress, elapsed time, and measured average digits per second. It writes plain decimal text. Ensure the machine has enough RAM and disk space before requesting very large outputs.

A GitHub Actions workflow builds and tests the engine and can run a manually selected precision. Its hosted runner is for builds and small tests, not a guarantee of record-scale performance. The 314-million-digits-in-10-seconds goal is not yet demonstrated; it requires benchmarking on the actual target hardware and further arithmetic, memory, and parallel-scheduling work.

## Accuracy and limits

The browser verifier performs bounded independent checks; it is not a formal proof of every generated digit. The native CI test checks a known 1,000-digit prefix. Large outputs need additional independent verification before being treated as authoritative.

The dedicated record-scale design is documented in [docs/HPC-ARCHITECTURE.md](docs/HPC-ARCHITECTURE.md).
