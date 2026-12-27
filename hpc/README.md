# PiVault Native HPC Engines

These are separate native companions to the static browser app. They use GMP exact integer arithmetic and do not depend on browser memory.

## Resumable engine (recommended for large runs)

Build on Linux:

```bash
sudo apt-get install g++ libgmp-dev
g++ -O3 -DNDEBUG -std=c++20 -pthread hpc/pi_resume.cpp -lgmpxx -lgmp -o pi_resume
```

Start a calculation:

```bash
./pi_resume 100000000 8 pi.txt pi.checkpoint
```

Extend the same result later:

```bash
./pi_resume 101000000 8 pi.txt pi.checkpoint
```

Arguments are `pi_resume <target-digits> [threads] [output-file] [checkpoint-file]`. The target is the total number of digits after the decimal point, not the number to add.

The checkpoint stores the Chudnovsky binary-splitting triple, exact square-root remainder, and exact quotient/remainder. When extending, the engine calculates only newly required series terms, extends the square root from its saved remainder, and reuses the saved quotient remainder when the series term count is unchanged. If new terms change the series ratio, it performs a fresh exact final division. It appends only the new decimal suffix to the output file.

The output is replaced through a temporary file, then the checkpoint is atomically published. Keep both `pi.txt` and `pi.checkpoint` together. If a run is interrupted after output publication but before checkpoint publication, rerunning the same target safely rebuilds the output from the last committed checkpoint.

The engine prints its calculation stages, elapsed time, and peak resident memory reported by Linux. Peak RAM can be substantial at 100 million digits; use a machine with ample ECC RAM and free disk space. The engine is resumable, but it is not out-of-core: GMP working integers and the final output conversion still require RAM. It is not integrated with the browser app and cannot import the browser's IndexedDB checkpoint.

## Original one-shot engine

`pi_hpc.cpp` remains the one-shot benchmark baseline:

```bash
g++ -O3 -DNDEBUG -std=c++20 -pthread hpc/pi_hpc.cpp -lgmpxx -lgmp -o pi_hpc
./pi_hpc 100000 8 pi.txt
```

Its reported rate includes calculation, square root, division, decimal conversion, and file writing. Benchmark representative sizes before making speed claims.

## Validation

GitHub Actions builds the resumable engine, checks the known 100-digit prefix, tests a same-series extension, tests an extension that adds new Chudnovsky terms, and compares the resumed output with a fresh calculation.
