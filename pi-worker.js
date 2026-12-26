// Sequential Rabinowitz–Wagon spigot. Work is incremental within this worker.
let a=null,idx=0,predigit=0,nines=0,started=false;
function init(total){const len=Math.floor(total*10/3)+1;a=new Array(len).fill(2);idx=0;predigit=0;nines=0;started=true;}
function nextDigit(){let q=0;for(let i=a.length-1;i>=0;i--){const x=10*a[i]+q*(i+1);const d=2*(i+1)-1;a[i]=x%d;q=Math.floor(x/d);}a[0]=q%10;q=Math.floor(q/10);let out="";if(q===9){nines++;}else if(q===10){out=String(predigit+1)+"0".repeat(nines);predigit=0;nines=0;}else{out=String(predigit)+"9".repeat(nines);predigit=q;nines=0;}idx++;return out;}
self.onmessage=e=>{const {type,count,already}=e.data;if(type!=="generate")return;try{if(!started){init(5000); // capacity for the prototype's sequential range
// seed state by calculating all requested prior digits; the UI normally restores cache after refresh.
let seed="";while(seed.length<already+1)seed+=nextDigit();seed=seed.slice(0,already+1);if(seed[0]!=="3")throw new Error("Pi worker initialization failed.");}
let out="";while(out.length<count){out+=nextDigit();}self.postMessage({type:"chunk",digits:out});self.postMessage({type:"done"});}catch(err){self.postMessage({type:"error",message:"Could not calculate this chunk: "+err.message});}};