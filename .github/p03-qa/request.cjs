'use strict';
// A local Fetch API boundary only. No listener or live URL. The caller must
// supply an ingress policy before this could be adapted to a real service.
const base = 'https://p03.invalid/v1/';
const operations = new Set(['consent','grant','event','revoke']);
function response(status,body='{"accepted":false}') {
  return new Response(body,{status,headers:{'content-type':'application/json','cache-control':'no-store'}});
}
async function receive(request,handle) {
  const operation = request.url.slice(base.length);
  if (!operations.has(operation) || request.url !== base+operation || request.method !== 'POST' ||
      request.headers.has('authorization') || request.headers.has('cookie') ||
      request.headers.has('referer') || request.headers.has('content-encoding') ||
      request.headers.get('content-type') !== 'application/json') return response(400);
  const proof = request.headers.get('x-p03-proof') ?? undefined;
  try {
    let length = 0;
    const bytes = new Uint8Array(256);
    if (request.body) {
      for await (const chunk of request.body) {
        if (length + chunk.byteLength > bytes.length) return response(413);
        bytes.set(chunk,length);
        length += chunk.byteLength;
      }
    }
    const body = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,length));
    const result = await handle({operation,proof,body});
    return response(result.status,result.body);
  } catch { return response(503); }
}
async function localExchange(handle,{operation,proof,body}) {
  if (!operations.has(operation)) throw Error('Unsupported operation');
  const headers = {'content-type':'application/json'};
  if (proof !== undefined) headers['x-p03-proof'] = proof;
  const request = new Request(base+operation,{method:'POST',headers,body,
    redirect:'error',referrerPolicy:'no-referrer',credentials:'omit'});
  const result = await receive(request,handle);
  return {status:result.status,body:await result.text()};
}
module.exports = {receive,localExchange};
