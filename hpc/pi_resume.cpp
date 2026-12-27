// PiVault resumable native engine: exact GMP Chudnovsky binary splitting.
#include <gmpxx.h>
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <future>
#include <iostream>
#include <limits>
#include <stdexcept>
#include <string>
#include <thread>
#ifndef __EMSCRIPTEN__
#include <sys/resource.h>
#endif

namespace fs=std::filesystem;
namespace {
constexpr uint64_t VERSION=1, GUARD=32;
const mpz_class A("13591409"), B("545140134"), C3("10939058860032000");
struct Triple { mpz_class p,q,t; };
struct State {
  uint64_t digits=0,terms=0;
  Triple series;
  mpz_class root,sqrtRem,quotient,divRem;
};
Triple combine(const Triple& l,const Triple& r) {
  return {l.p*r.p,l.q*r.q,l.t*r.q+l.p*r.t};
}
bool reserve(std::atomic<unsigned long>& slots) {
  auto n=slots.load(std::memory_order_relaxed);
  while(n && !slots.compare_exchange_weak(n,n-1,std::memory_order_acquire,std::memory_order_relaxed)) {}
  return n!=0;
}
Triple split(uint64_t a,uint64_t b,std::atomic<unsigned long>& slots) {
  if(b-a==1) {
    if(a==0) return {1,1,A};
    mpz_class k(a),p=(6*k-5)*(2*k-1)*(6*k-1),q=k*k*k*C3,t=p*(A+B*k);
    if(a&1) t=-t;
    return {p,q,t};
  }
  const uint64_t m=a+(b-a)/2;
#ifndef __EMSCRIPTEN__
  if(b-a>=32 && reserve(slots)) {
    auto work=[&slots,a,m]() {
      try { auto v=split(a,m,slots); slots.fetch_add(1,std::memory_order_release); return v; }
      catch(...) { slots.fetch_add(1,std::memory_order_release); throw; }
    };
    std::future<Triple> left;
    try { left=std::async(std::launch::async,work); }
    catch(...) { slots.fetch_add(1,std::memory_order_release); return combine(split(a,m,slots),split(m,b,slots)); }
    auto right=split(m,b,slots);
    return combine(left.get(),right);
  }
#endif
  return combine(split(a,m,slots),split(m,b,slots));
}
uint64_t parse(const char* s,const char* label) {
  try {
    size_t n=0; auto v=std::stoull(s,&n);
    if(s[n] != '\0' || !v) throw std::runtime_error("");
    return static_cast<uint64_t>(v);
  } catch(...) { throw std::runtime_error(std::string("Invalid ")+label+"."); }
}
uint64_t termsFor(uint64_t d) {
  return static_cast<uint64_t>(std::ceil(static_cast<long double>(d)/14.1816474627L))+2;
}
void put64(FILE* f,uint64_t v) { if(std::fwrite(&v,sizeof(v),1,f)!=1) throw std::runtime_error("Checkpoint write failed."); }
uint64_t get64(FILE* f) { uint64_t v; if(std::fread(&v,sizeof(v),1,f)!=1) throw std::runtime_error("Truncated checkpoint."); return v; }
void putZ(FILE* f,const mpz_class& z) { if(!mpz_out_raw(f,z.get_mpz_t())) throw std::runtime_error("Checkpoint integer write failed."); }
mpz_class getZ(FILE* f) { mpz_class z; if(!mpz_inp_raw(z.get_mpz_t(),f)) throw std::runtime_error("Invalid checkpoint integer."); return z; }
void save(const std::string& path,const State& s) {
  const std::string tmp=path+".tmp"; FILE* f=std::fopen(tmp.c_str(),"wb");
  if(!f) throw std::runtime_error("Cannot create checkpoint.");
  try {
    const char magic[8]={'P','I','V','H','P','C','0','1'};
    if(std::fwrite(magic,1,8,f)!=8) throw std::runtime_error("Checkpoint header write failed.");
    put64(f,VERSION); put64(f,s.digits); put64(f,s.terms);
    putZ(f,s.series.p); putZ(f,s.series.q); putZ(f,s.series.t);
    putZ(f,s.root); putZ(f,s.sqrtRem); putZ(f,s.quotient); putZ(f,s.divRem);
    if(std::fflush(f)) throw std::runtime_error("Checkpoint flush failed.");
    if(std::fclose(f)) { f=nullptr; throw std::runtime_error("Checkpoint close failed."); }
    f=nullptr;
    std::error_code ec; fs::rename(tmp,path,ec);
    if(ec) { fs::remove(path,ec); ec.clear(); fs::rename(tmp,path,ec); }
    if(ec) throw std::runtime_error("Checkpoint publish failed: "+ec.message());
  } catch(...) { if(f) std::fclose(f); std::error_code ec; fs::remove(tmp,ec); throw; }
}
State load(const std::string& path) {
  FILE* f=std::fopen(path.c_str(),"rb"); if(!f) throw std::runtime_error("Cannot open checkpoint.");
  try {
    char magic[8]; const char expected[8]={'P','I','V','H','P','C','0','1'};
    if(std::fread(magic,1,8,f)!=8 || !std::equal(magic,magic+8,expected)) throw std::runtime_error("Unknown checkpoint format.");
    if(get64(f)!=VERSION) throw std::runtime_error("Unsupported checkpoint version.");
    State s; s.digits=get64(f); s.terms=get64(f);
    s.series.p=getZ(f); s.series.q=getZ(f); s.series.t=getZ(f);
    s.root=getZ(f); s.sqrtRem=getZ(f); s.quotient=getZ(f); s.divRem=getZ(f);
    if(std::fgetc(f)!=EOF) throw std::runtime_error("Unexpected checkpoint trailing data.");
    std::fclose(f); return s;
  } catch(...) { std::fclose(f); throw; }
}
void publish(const std::string& path,const std::string& suffix,const std::string& full,uint64_t oldDigits) {
  const std::string tmp=path+".tmp"; std::ofstream out(tmp,std::ios::binary|std::ios::trunc);
  if(!out) throw std::runtime_error("Cannot create output temporary file.");
  if(!oldDigits) out<<"3."<<full.substr(1);
  else {
    std::ifstream in(path,std::ios::binary);
    if(!in) throw std::runtime_error("Existing output is missing; restore it before resuming.");
    uint64_t left=oldDigits+2; char buf[1<<20];
    while(left) {
      auto n=static_cast<std::streamsize>(std::min<uint64_t>(left,sizeof(buf)));
      in.read(buf,n); if(in.gcount()!=n) throw std::runtime_error("Existing output is shorter than checkpoint.");
      out.write(buf,n); left-=static_cast<uint64_t>(n);
    }
    out<<suffix;
  }
  out<<'\n'; out.flush(); if(!out) throw std::runtime_error("Output write failed.");
  out.close(); std::error_code ec; fs::rename(tmp,path,ec);
  if(ec) { fs::remove(path,ec); ec.clear(); fs::rename(tmp,path,ec); }
  if(ec) throw std::runtime_error("Output publish failed: "+ec.message());
}
void reportPeakRss() {
#ifndef __EMSCRIPTEN__
  rusage usage{};
  if(getrusage(RUSAGE_SELF,&usage)==0)
    std::cout<<"Peak resident memory: "<<(static_cast<uint64_t>(usage.ru_maxrss)*1024/1048576)<<" MiB (Linux ru_maxrss units)\n";
#endif
}
}

extern "C" int pi_resume_import_state(
    const char* path, const char* digits, const char* terms,
    const char* p, const char* q, const char* t,
    const char* root, const char* sqrtRem,
    const char* quotient, const char* divRem) {
  try {
    State s;
    s.digits=parse(digits,"saved digit count");
    s.terms=parse(terms,"saved term count");
    auto set=[&](mpz_class& value,const char* raw) {
      return raw && mpz_set_str(value.get_mpz_t(),raw,10)==0;
    };
    if(!set(s.series.p,p) || !set(s.series.q,q) || !set(s.series.t,t) ||
       !set(s.root,root) || !set(s.sqrtRem,sqrtRem) ||
       !set(s.quotient,quotient) || !set(s.divRem,divRem))
      return 2;
    if(s.series.p<=0 || s.series.q<=0 || s.series.t<=0 ||
       s.root<=0 || s.sqrtRem<0 || s.sqrtRem>=2*s.root+1 ||
       s.quotient<=0 || s.divRem<0 || s.divRem>=s.series.t)
      return 3;
    save(path,s);
    return 0;
  } catch(...) { return 1; }
}

int main(int argc,char** argv) {
  if(argc<2 || argc>5) {
    std::cerr<<"Usage: pi_resume <target-digits> [threads] [output-file] [checkpoint-file]\n"; return 2;
  }
  try {
    const uint64_t target=parse(argv[1],"target digit count");
    if(target>std::numeric_limits<unsigned long>::max()-GUARD-1) throw std::runtime_error("Target precision exceeds this GMP build's supported range.");
    const uint64_t threads=argc>=3?parse(argv[2],"thread count"):std::max(1u,std::thread::hardware_concurrency());
    if(threads>256) throw std::runtime_error("Thread count must be 1–256.");
    const std::string output=argc>=4?argv[3]:"pi.txt", checkpoint=argc>=5?argv[4]:"pi.checkpoint";
    const auto started=std::chrono::steady_clock::now();
    State s; uint64_t oldDigits=0;
    if(fs::exists(checkpoint)) {
      s=load(checkpoint); oldDigits=s.digits;
      if(target<=oldDigits) throw std::runtime_error("Target must exceed saved digit count.");
      std::cout<<"Resuming from "<<oldDigits<<" digits.\n";
    } else { s.series={1,1,0}; std::cout<<"Starting from zero saved digits.\n"; }
    const uint64_t targetTerms=termsFor(target);
    const bool sameSeries=(s.terms==targetTerms);
    if(!sameSeries) {
      std::cout<<"Computing only new Chudnovsky terms ("<<s.terms<<" to "<<targetTerms<<")...\n";
      std::atomic<unsigned long> slots{static_cast<unsigned long>(threads-1)};
      Triple extra=split(s.terms,targetTerms,slots);
      s.series=combine(s.series,extra); s.terms=targetTerms;
    } else std::cout<<"Series checkpoint already has the required terms.\n";
    const uint64_t added=target-oldDigits;
    std::cout<<"Extending exact square root...\n";
    mpz_class root,sqrtRem;
    if(!oldDigits) {
      mpz_class scale,radicand;
      mpz_ui_pow_ui(scale.get_mpz_t(),10,target+GUARD);
      radicand=10005*scale*scale; mpz_sqrt(root.get_mpz_t(),radicand.get_mpz_t());
      sqrtRem=radicand-root*root;
    } else {
      mpz_class factor; mpz_ui_pow_ui(factor.get_mpz_t(),10,added);
      const mpz_class base=s.root*factor;
      mpz_class correction,squareRemainder;
      if(factor<2*s.root) {
        const mpz_class u=s.sqrtRem*factor;
        correction=u/(2*s.root);
        mpz_class residual=u-2*s.root*correction;
        if(correction*correction>residual*factor) {
          --correction; residual=u-2*s.root*correction;
        }
        root=base+correction;
        sqrtRem=residual*factor-correction*correction;
      } else {
        // Large jumps need the general exact Newton correction.
        const mpz_class scaled=s.sqrtRem*factor*factor;
        correction=factor;
        for(;;) {
          mpz_class next=(correction+scaled/(2*base+correction))>>1;
          if(next>=correction) break;
          correction=next;
        }
        while(correction*(2*base+correction)>scaled) --correction;
        while((correction+1)*(2*base+correction+1)<=scaled) ++correction;
        root=base+correction;
        sqrtRem=scaled-correction*(2*base+correction);
      }
    }
    std::cout<<"Updating exact quotient...\n";
    mpz_class quotient,divRem;
    if(oldDigits && sameSeries) {
      mpz_class factor; mpz_ui_pow_ui(factor.get_mpz_t(),10,added);
      const mpz_class scaled=s.divRem*factor+426880*s.series.q*(root-s.root*factor);
      quotient=s.quotient*factor+scaled/s.series.t; divRem=scaled%s.series.t;
    } else {
      mpz_class numerator=426880*root*s.series.q;
      quotient=numerator/s.series.t; divRem=numerator%s.series.t;
    }
    mpz_class guardScale; mpz_ui_pow_ui(guardScale.get_mpz_t(),10,GUARD);
    mpz_class integerAtScale=quotient/guardScale;
    std::string full,suffix;
    if(!oldDigits) {
      full=integerAtScale.get_str();
      if(full.size()<target+1) full.insert(0,target+1-full.size(),'0');
      if(full.size()!=target+1 || full[0]!='3') throw std::runtime_error("Output sanity check failed.");
    } else {
      mpz_class mod; mpz_ui_pow_ui(mod.get_mpz_t(),10,added);
      mpz_class suffixValue=integerAtScale%mod; suffix=suffixValue.get_str();
      if(suffix.size()<added) suffix.insert(0,added-suffix.size(),'0');
      if(suffix.size()!=added) throw std::runtime_error("Suffix length mismatch.");
    }
    std::cout<<"Writing output and atomically updating checkpoint...\n";
    publish(output,suffix,full,oldDigits);
    s.digits=target; s.root=root; s.sqrtRem=sqrtRem; s.quotient=quotient; s.divRem=divRem;
    save(checkpoint,s);
    const double seconds=std::chrono::duration<double>(std::chrono::steady_clock::now()-started).count();
    std::cout<<"Added "<<added<<" digits; total "<<target<<". Terms: "<<s.terms<<"; threads: "<<threads
             <<"; elapsed: "<<seconds<<" s\nOutput: "<<output<<"\nCheckpoint: "<<checkpoint<<"\n";
    reportPeakRss();
  } catch(const std::exception& e) { std::cerr<<"pi_resume: "<<e.what()<<'\n'; return 1; }
  return 0;
}
