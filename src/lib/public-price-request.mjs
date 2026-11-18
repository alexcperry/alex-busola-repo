/** Anonymous public page discovery is read-only; unreviewed POST APIs are denied. */
export function readOnlyPriceRequest(request){
 const method=String(request?.method||'').toUpperCase();
 return method==='GET'||method==='HEAD';
}
