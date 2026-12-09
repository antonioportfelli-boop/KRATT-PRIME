import { canonicalizeEvidencePayload, computeEvidenceCardDigest, verifyEvidenceCardDigest } from '../../../kratt-core/src/evidence-integrity.mjs';

export const REPOSITORIES=Object.freeze({
  'kratt-prime-personal':'antonioportfelli-boop/KRATT-PRIME',
  'kratt-prime-organization':'3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME',
});
export const WORKFLOWS=Object.freeze({
  ci:'CI',kratt_prime_ci:'KRATT PRIME CI',hardening:'KRATT hardening checks',
  governed_inference_durability:'Governed inference durability',
});
export const SHA=/^[a-f0-9]{40}$/;
export const DIGEST=/^sha256:[a-f0-9]{64}$/;
export const MAX_FILES=10000;
export const MAX_JOURNAL=256;
export function requireThat(ok,code){if(!ok)throw new Error(code);}
export const idOk=n=>Number.isSafeInteger(n)&&n>0;
export const timeOk=t=>typeof t==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(t)&&Number.isFinite(Date.parse(t));
export const pathOk=p=>typeof p==='string'&&p.length<=4096&&!p.includes('\0')&&p.split('/').every(s=>s&&s!=='.'&&s!=='..');
export function safeCopy(input,{maxBytes=8_000_000,maxNodes=200_000}={}){
  const stack=[[input,0]], seen=new WeakSet();
  let count=0;
  while(stack.length){
    const [v,d]=stack.pop();
    requireThat(++count<=maxNodes&&d<=64,'DATA_LIMIT');
    if(v===null||typeof v==='boolean'||typeof v==='string')continue;
    if(typeof v==='number'){requireThat(Number.isFinite(v),'DATA_NUMBER');continue;}
    requireThat(typeof v==='object'&&!seen.has(v),'DATA_SHAPE');
    seen.add(v);
    const keys=Reflect.ownKeys(v);
    const array=Array.isArray(v);
    requireThat(array?keys.length===v.length+1:
      [Object.prototype,null].includes(Object.getPrototypeOf(v)),'DATA_OBJECT');
    for(const key of keys){
      if(array&&key==='length')continue;
      requireThat(typeof key==='string'&&!['__proto__','constructor','prototype'].includes(key)&&
        (!array||/^(0|[1-9]\d*)$/.test(key)&&Number(key)<v.length),'DATA_KEY');
      const desc=Object.getOwnPropertyDescriptor(v,key);
      requireThat(desc?.enumerable&&Object.hasOwn(desc,'value'),'DATA_ACCESSOR');
      stack.push([desc.value,d+1]);
    }
  }
  const raw=JSON.stringify(input);
  requireThat(Buffer.byteLength(raw)<=maxBytes,'DATA_BYTES');
  return JSON.parse(raw);
}
export function exactKeys(obj,keys){
  return obj!==null&&typeof obj==='object'&&!Array.isArray(obj)&&
    Object.keys(obj).length===keys.length&&keys.every(k=>Object.hasOwn(obj,k));
}
export const digest=obj=>computeEvidenceCardDigest(obj);
export const checkDigest=obj=>verifyEvidenceCardDigest(obj).ok;
export function seal(obj){
  requireThat(!Object.hasOwn(obj,'contentDigest'),'DIGEST_ALREADY_SET');
  const copy=safeCopy(obj);
  canonicalizeEvidencePayload(copy);
  return {...copy,contentDigest:digest(copy)};
}
export function publicReason(error){
  return typeof error?.message==='string'&&/^[A-Z][A-Z_0-9]{2,80}$/.test(error.message)?error.message:'CONTINUUM_FAILURE';
}
