# PiVault Native HPC Engine

This is a **separate native companion** to the browser app. It is inspired by general techniques used by high-performance Pi programs—balanced Chudnovsky binary splitting, parallel task decomposition, exact large-integer arithmetic, and measured end-to-end throughput. It does not contain or call y-cruncher code.

## Build (Linux)

Requires a C++20 compiler, GMP development headers/libraries, and pthreads.

\`\`\`bash
sudo apt-get install g++ libgmp-dev
g++ -O3 -DNDEBUG -std=c++20 -pthread pi_hpc.cpp -lgmpxx -lgmp -o pi_hpc
./pi_hpc 100000 8 pi.txt
\`\`\`

Arguments: \`pi_hpc <decimal-digits> [threads] [output-file]\`.

The reported digits/second includes Chudnovsky calculation, exact square root/division, decimal conversion, and writing the output file. It is an end-to-end native benchmark, not a kernel-only rate.

## Current scope

- Exact GMP integer arithmetic.
- Balanced Chudnovsky binary splitting.
- Bounded recursive parallelism (the requested thread count controls task decomposition depth).
- Decimal output written to a file.
- A GitHub Actions smoke test checks the first 100 decimal digits.

This first native version is a correctness/performance baseline, **not a trillion-digit or out-of-core engine**. It currently holds its working integers and final decimal string in RAM. It does not yet have FFT/NTT dispatch under PiVault's control, disk-backed arithmetic blocks, resumable subtree checkpoints, or browser integration. Benchmark it on representative sizes before making speed claims. The static GitHub Pages app continues using its JavaScript BigInt worker.
