# PiVault HPC: record-scale computation architecture

## Status and objective

This document is an engineering blueprint, not a claim that PiVault currently computes at record scale. The current browser app is a BigInt Chudnovsky binary-splitting prototype; it is still not a record-scale engine. A 314-trillion-digit run requires a dedicated HPC implementation, storage system, independent verification, and a measured performance campaign.

The target is to exceed the published 314-trillion-decimal-digit milestone and beat the approximately 110-day reference runtime. A 90-day run is a stretch goal: it requires at least 1.22x end-to-end throughput versus a 110-day baseline, plus additional operational headroom. No hardware list can guarantee that result without representative benchmarks.

## 1. Arithmetic architecture

Use Chudnovsky with exact integer binary splitting for consecutive decimal digits:

\[
\pi = \frac{426880\sqrt{10005}}{S}
\]

\[
S=\sum_{k=0}^{N-1}
\frac{(-1)^k(6k)!(13591409+545140134k)}
{(3k)!(k!)^3 640320^{3k}}
\]

The series contributes approximately 14 decimal digits per term. Choose the term count from the requested precision plus guard digits; do not hard-code a trillion-scale count without a precision proof.

Represent a contiguous interval by a triple (P,Q,T). Combine adjacent left and right intervals with:

- P = P_left * P_right
- Q = Q_left * Q_right
- T = T_left * Q_right + P_left * T_right

The leaf recurrence must be implemented from a published, independently tested Chudnovsky binary-splitting definition. Validate leaf values and small interval results against a separate arbitrary-precision reference before scaling.

### Tree scheduler

- Build a balanced interval tree; avoid a left-deep accumulation chain.
- Use a bounded task scheduler with work stealing for small and medium subtrees.
- Persist completed large subtrees as immutable objects.
- Keep only a bounded number of large operands resident.
- Release child buffers after their parent result is durably written and verified.
- Record interval boundaries, algorithm version, precision, and checksums in each node manifest.

## 2. Multiplication backends

Use a measured size-based dispatcher rather than forcing one algorithm for every operand:

1. Schoolbook for small operands.
2. Karatsuba and Toom-Cook for intermediate sizes.
3. FFT or exact NTT/CRT for very large operands.

For NTT, split integers into bounded coefficients, transform under multiple suitable primes, multiply pointwise, inverse-transform, reconstruct with the Chinese Remainder Theorem, then normalize carries. The product of the moduli must exceed the maximum possible unreduced coefficient magnitude; otherwise reconstruction is not unique.

For FFT, use bounded coefficient splitting, conservative rounding-error analysis, residual checks, and independent modular verification. Floating-point FFT output must never be accepted solely because it looks integral.

AVX-512 can accelerate CPU transforms, coefficient arithmetic, and carry propagation where the selected implementation benefits from vectorization. GPU transforms should be introduced only after end-to-end benchmarks include host/device transfer, staging, synchronization, and memory pressure. Keep a trusted CPU backend as a reference path.

## 3. Out-of-core storage

Do not rely on operating-system swap as the main large-integer storage system. Implement an explicit block store and bounded buffer manager.

### Storage tiers

- Scratch tier: fast NVMe stripe for disposable transform buffers and temporary operands.
- Durable checkpoint tier: independent redundant storage for completed tree nodes and manifests.
- Output tier: separate durable storage for decimal output, verification records, and final checksums.

RAID 0 may be used for disposable scratch throughput, but never as the only copy of a checkpoint or output. A single member failure destroys a RAID-0 stripe.

### Block-store requirements

Each object should have a stable identifier, byte length, format version, interval range, precision metadata, checksum, and durable state. Use asynchronous I/O, bounded queues, aligned blocks, and backpressure. Persist object data first, verify it, then atomically publish its manifest entry.

Plan capacity from measured peak temporary storage, not output size alone. The decimal output itself is roughly 314 TB when stored as one byte per digit; arithmetic temporaries and checkpoints can require multiples of that. The prior record run's reported storage footprint was much larger than the output, so a 150 TB disk estimate is not an adequate design basis.

## 4. Final square root, division, and decimal conversion

Use exact fixed-point or integer arithmetic with explicit guard digits. Do not use binary floating-point sqrt or division for final digit production.

For integer square root, use a proven integer Newton iteration and verify the result with inequalities:

x*x <= A < (x+1)*(x+1)

For final division, retain guard digits until a rigorous rounding/truncation bound proves the requested decimal prefix. Stream output in independently addressable blocks; record each block's digit offset, length, checksum, and validation status. Re-read the completed output from storage during final audit.

## 5. Fault tolerance

Assume failures during a multi-month run.

- ECC RAM, memory scrubbing, machine-check logging, and thermal monitoring.
- Immutable checkpoint objects and redundant durable copies.
- Per-block checksums plus modular arithmetic checks on large products.
- UPS-backed shutdown and restartable job manifests.
- Atomic manifest publication; never overwrite the only valid checkpoint.
- Recovery tests that deliberately kill workers and interrupt writes.
- Periodic full inventory scans and restore drills.

A checkpoint is valid only after its data is durable, its checksum is verified, and its manifest entry is committed.

## 6. Independent verification

Bellard's formula is an independent base-16 digit-extraction method, not a magic proof of every preceding decimal digit. Use it to verify selected hexadecimal blocks at independently chosen offsets, with rigorous precision bounds and careful radix conversion.

Use multiple layers:

1. Modular checks on intermediate multiplications.
2. Recompute selected binary-splitting intervals with a separate implementation.
3. Independently calculate selected distant blocks with Bellard's formula.
4. Establish a rigorous interval containing the true value of pi and narrow enough to uniquely determine the reported decimal digits.
5. Re-read and checksum the complete final output.

The verifier should not share the primary engine's multiplication, decimal conversion, or file-writing code. Common-mode bugs defeat nominally independent checks.

## 7. Hardware sizing and procurement gates

The 314-trillion-digit reference system is a more useful baseline than speculative parts lists: it reportedly used dual AMD EPYC 9965 processors, 1.5 TB ECC RAM, and 40 enterprise 61.44 TB NVMe drives, with a run time around 110 days and very large temporary I/O.

For a new attempt, benchmark candidate CPUs, memory channels, PCIe topology, NVMe sustained writes, SSD endurance, and GPU offload using representative operand sizes. Procurement should follow measured requirements:

- RAM: enough for the chosen in-memory working set plus OS and I/O buffers, with ECC.
- NVMe: capacity based on measured peak live objects and checkpoint retention, not just final output.
- Endurance: calculate total host writes from a pilot run and select drives with suitable endurance and warranty.
- Redundancy: separate scratch from durable checkpoint and output storage.
- Power/cooling: size for sustained worst-case load, not short boost benchmarks.

Do not promise a 90-day completion until a scaled pilot demonstrates the required end-to-end throughput with margin.

## 8. Performance campaign

A credible route to a faster run is measurement-led:

1. Establish correctness with small known π prefixes and independent libraries.
2. Benchmark multiplication algorithms over a logarithmic range of operand sizes.
3. Profile binary-splitting combine costs, peak live memory, and bytes read/written.
4. Benchmark out-of-core operation with realistic storage contention.
5. Compare CPU-only and GPU-assisted paths using wall-clock time, not kernel throughput.
6. Run long-duration endurance tests and fault-injection recovery drills.
7. Extrapolate only from representative workloads and publish uncertainty bounds.

The 90-day goal corresponds to approximately 40.3 million decimal digits per second averaged over the entire run for 314 trillion digits. This is about 1.22x the average throughput of a 110-day run, before allowing for verification, downtime, or safety margin.

## 9. Suggested implementation layout

```text
hpc/
  arithmetic/
    bigint/
    binary_split/
    multiplication/
      schoolbook/
      karatsuba/
      toom_cook/
      fft/
      ntt_crt/
    integer_sqrt/
  scheduler/
    task_graph/
    bounded_executor/
    memory_budget/
  storage/
    block_store/
    async_io/
    checkpoint/
    recovery/
  verification/
    modular/
    bellard/
    independent_blocks/
    interval_proof/
    output_audit/
  benchmarks/
  fault_injection/
  docs/
```

## 10. Scope boundary

This HPC engine is a separate native C++20 project component. It must not be presented as running inside the static GitHub Pages browser app. The web app can become a viewer for verified digit blocks served by a backend, while the HPC engine performs the computation on dedicated infrastructure.
