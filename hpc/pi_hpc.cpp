// PiVault native HPC companion: exact Chudnovsky binary splitting with bounded parallel recursion.
// This is an independent native engine, not y-cruncher and not loaded by the GitHub Pages app.
#include <gmpxx.h>
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <future>
#include <fstream>
#include <iostream>
#include <limits>
#include <stdexcept>
#include <string>
#include <thread>

namespace {
constexpr unsigned long GUARD_DIGITS = 32;
const mpz_class A("13591409");
const mpz_class B("545140134");
const mpz_class C3_OVER_24("10939058860032000");

struct Triple { mpz_class p, q, t; };

Triple combine(const Triple& l, const Triple& r) {
    Triple out;
    out.p = l.p * r.p;
    out.q = l.q * r.q;
    out.t = l.t * r.q + l.p * r.t;
    return out;
}

bool reserveWorker(std::atomic<unsigned long>& available) {
    unsigned long current = available.load(std::memory_order_relaxed);
    while (current != 0) {
        if (available.compare_exchange_weak(
                current, current - 1,
                std::memory_order_acquire,
                std::memory_order_relaxed))
            return true;
    }
    return false;
}

Triple split(unsigned long a, unsigned long b,
             std::atomic<unsigned long>& availableWorkers) {
    if (b - a == 1) {
        if (a == 0) return {mpz_class(1), mpz_class(1), A};
        const mpz_class k(a);
        const mpz_class p = (6*k - 5) * (2*k - 1) * (6*k - 1);
        const mpz_class q = k*k*k*C3_OVER_24;
        mpz_class t = p * (A + B*k);
        if (a & 1UL) t = -t;
        return {p, q, t};
    }

    const unsigned long mid = a + (b-a)/2;
    // Each async branch reserves one slot first, so live worker tasks
    // never exceed the user's requested thread count.
    if (b-a >= 32 && reserveWorker(availableWorkers)) {
        try {
            auto leftFuture = std::async(std::launch::async,
                [&availableWorkers, a, mid]() {
                    try {
                        Triple left = split(a, mid, availableWorkers);
                        availableWorkers.fetch_add(1, std::memory_order_release);
                        return left;
                    } catch (...) {
                        availableWorkers.fetch_add(1, std::memory_order_release);
                        throw;
                    }
                });
            try {
                Triple right = split(mid, b, availableWorkers);
                Triple left = leftFuture.get();
                return combine(left, right);
            } catch (...) {
                // The future joins its task before this scope exits.
                throw;
            }
        } catch (const std::system_error&) {
            availableWorkers.fetch_add(1, std::memory_order_release);
            // Thread creation can fail under system resource pressure;
            // correctness is preserved by falling back to serial recursion.
        }
    }
    return combine(split(a, mid, availableWorkers),
                   split(mid, b, availableWorkers));
}

unsigned long parseUnsigned(const char* value, const char* label) {
    try {
        std::size_t used = 0;
        const auto parsed = std::stoull(value, &used);
        if (value[used] != '\0' || parsed == 0 ||
            parsed > std::numeric_limits<unsigned long>::max())
            throw std::invalid_argument("range");
        return static_cast<unsigned long>(parsed);
    } catch (...) {
        throw std::runtime_error(std::string("Invalid ") + label + ".");
    }
}
}

int main(int argc, char** argv) {
    if (argc < 2 || argc > 4) {
        std::cerr << "Usage: pi_hpc <decimal-digits> [threads] [output-file]\n";
        return 2;
    }
    try {
        const unsigned long digits = parseUnsigned(argv[1], "digit count");
        const unsigned long detectedThreads = std::max(1u, std::thread::hardware_concurrency());
        const unsigned long threadCount = argc >= 3
            ? parseUnsigned(argv[2], "thread count")
            : detectedThreads;
        if (threadCount > 256)
            throw std::runtime_error("Thread count must be between 1 and 256.");
        const std::string outputPath = argc >= 4 ? argv[3] : "pi.txt";
        if (digits > std::numeric_limits<unsigned long>::max() - GUARD_DIGITS - 1)
            throw std::runtime_error("Requested precision is too large for this build.");

        const auto started = std::chrono::steady_clock::now();
        const unsigned long terms = static_cast<unsigned long>(
            std::ceil(static_cast<long double>(digits) / 14.1816474627L)) + 2;
        std::atomic<unsigned long> availableWorkers{threadCount - 1};
        Triple result = split(0, terms, availableWorkers);
        mpz_class scale;
        mpz_ui_pow_ui(scale.get_mpz_t(), 10, digits + GUARD_DIGITS);
        mpz_class radicand = 10005 * scale * scale;
        mpz_class root;
        mpz_sqrt(root.get_mpz_t(), radicand.get_mpz_t());

        mpz_class numerator = 426880 * root * result.q;
        mpz_class quotient = numerator / result.t;
        mpz_class guardScale;
        mpz_ui_pow_ui(guardScale.get_mpz_t(), 10, GUARD_DIGITS);
        mpz_class integerAtScale = quotient / guardScale;
        std::string decimal = integerAtScale.get_str();
        if (decimal.size() < digits + 1) decimal.insert(0, digits + 1 - decimal.size(), '0');
        if (decimal.size() > digits + 1) decimal.resize(digits + 1);
        if (decimal.size() != digits + 1 || decimal[0] != '3')
            throw std::runtime_error("Internal precision check failed.");

        {
            std::ofstream out(outputPath, std::ios::binary);
            if (!out) throw std::runtime_error("Could not open output file.");
            out << "3." << decimal.substr(1) << '\n';
            if (!out) throw std::runtime_error("Writing the output file failed.");
        }
        const auto finished = std::chrono::steady_clock::now();
        const double seconds = std::chrono::duration<double>(finished-started).count();
        const double rate = seconds > 0 ? static_cast<double>(digits)/seconds : 0;
        std::cout << "Engine: PiVault native GMP / parallel binary splitting\n"
                  << "Terms: " << terms << "\n"
                  << "Maximum worker threads: " << threadCount << "\n"
                  << "Digits written: " << digits << "\n"
                  << "Elapsed (compute + decimal conversion + file write): " << seconds << " s\n"
                  << "Throughput: " << static_cast<unsigned long long>(rate) << " digits/s\n"
                  << "Output: " << outputPath << "\n";
    } catch (const std::exception& error) {
        std::cerr << "pi_hpc: " << error.what() << '\n';
        return 1;
    }
    return 0;
}
