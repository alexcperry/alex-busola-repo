/** FIFO admission for paid public-web reads. A cancelled waiter never starts
 * later and never releases a permit owned by another request. */
export function createPublicSourceWorkLimit(capacity:number){
 if(!Number.isSafeInteger(capacity)||capacity<1)throw Error('Invalid public source concurrency.');
 let active=0;
 const waiting:{signal:AbortSignal;grant:()=>void;cancel:()=>void}[]=[];
 const release=()=>{
  const next=waiting.shift();
  if(next){next.signal.removeEventListener('abort',next.cancel);next.grant();}
  else active--;
 };
 return async function run<T>(signal:AbortSignal,work:()=>Promise<T>):Promise<T>{
  signal.throwIfAborted();
  if(active<capacity)active++;
  else await new Promise<void>((resolve,reject)=>{
   const row={signal,grant:resolve,cancel:()=>{const index=waiting.indexOf(row);if(index>=0){waiting.splice(index,1);reject(signal.reason);}}};
   waiting.push(row);signal.addEventListener('abort',row.cancel,{once:true});
   if(signal.aborted)row.cancel();
  });
  try{signal.throwIfAborted();return await work();}finally{release();}
 };
}
