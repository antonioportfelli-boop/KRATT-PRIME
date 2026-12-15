// Canonical ASCII discovery profile; cryptographic verification remains in CIA.
export const fields = ['capabilities','challenge','destination','destinationSha','expiresAt','issuedAt','keyId','source','sourceSha','tenant','versions'] as const;
const roles = new Set('goliath-os cerberus toepaera kratt-prime omega jackbot prometheus genesis rastik pandora frame-9 steel aura ether-net9 koljat observatory nexus-omnilink'.split(' '));
const id=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const hex=(s:string,n:number)=>s.length===n&&/^[0-9a-f]+$/.test(s);
const list=(s:string,p:RegExp,n:number)=>{const a=s.split(',');return a.length<=n&&a.every((v,i)=>p.test(v)&&(i===0||a[i-1]<v));};
const time=(s:string)=>{if(!/^(0|[1-9][0-9]{0,12})$/.test(s))throw Error('UIP_TIME');return Number(s);};
export function encode(args:readonly string[]):string {
 if(args.length!==11||args.some(s=>typeof s!=='string'))throw Error('UIP_ARGUMENTS');
 const [capabilities,challenge,destination,destinationSha,ex,iss,keyId,source,sourceSha,tenant,versions]=args;
 const expiresAt=time(ex),issuedAt=time(iss);
 if(!list(capabilities,/^[a-z][a-z0-9.-]{0,63}$/,16)||!list(versions,/^[1-9]$/,9)||!hex(challenge,64)||!hex(destinationSha,40)||!hex(sourceSha,40)||!roles.has(source)||!roles.has(destination)||source===destination||!id.test(keyId)||!id.test(tenant)||expiresAt<=issuedAt||expiresAt-issuedAt>300000)throw Error('UIP_INVALID');
 const body={capabilities,challenge,destination,destinationSha,expiresAt,issuedAt,keyId,source,sourceSha,tenant,version:'sovereign-uip/v1',versions};
 return JSON.stringify({body,domain:'sovereign-cia/v1',kind:'uip-hello'});
}
