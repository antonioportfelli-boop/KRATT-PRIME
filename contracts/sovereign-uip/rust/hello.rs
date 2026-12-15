// Dependency-free canonical ASCII discovery encoder.
const ROLES: &str="goliath-os cerberus toepaera kratt-prime omega jackbot prometheus genesis rastik pandora frame-9 steel aura ether-net9 koljat observatory nexus-omnilink";
fn role(s:&str)->bool{ROLES.split_whitespace().any(|r|r==s)}
fn id(s:&str)->bool{let b=s.as_bytes();!b.is_empty()&&b.len()<=128&&b[0].is_ascii_alphanumeric()&&b.iter().all(|c|c.is_ascii_alphanumeric()||b"._:-".contains(c))}
fn hex(s:&str,n:usize)->bool{s.len()==n&&s.bytes().all(|c|c.is_ascii_digit()||(b'a'..=b'f').contains(&c))}
fn cap(s:&str)->bool{let b=s.as_bytes();!b.is_empty()&&b.len()<=64&&b[0].is_ascii_lowercase()&&b.iter().all(|c|c.is_ascii_lowercase()||c.is_ascii_digit()||b".-".contains(c))}
fn ver(s:&str)->bool{s.len()==1&&(b'1'..=b'9').contains(&s.as_bytes()[0])}
fn list(s:&str,p:fn(&str)->bool,n:usize)->bool{let a:Vec<_>=s.split(',').collect();a.len()<=n&&a.iter().all(|v|p(v))&&a.windows(2).all(|w|w[0]<w[1])}
fn time(s:&str)->Option<u64>{if s.is_empty()||s.len()>13||(s.len()>1&&s.starts_with('0'))||!s.bytes().all(|c|c.is_ascii_digit()){None}else{s.parse().ok()}}
pub fn encode(a:&[String])->Result<String,&'static str>{
 if a.len()!=11{return Err("UIP_ARGUMENTS")}
 let [caps,ch,dst,ds,ex,iss,k,src,ss,t,vs]=<&[String;11]>::try_from(a).map_err(|_|"UIP_ARGUMENTS")?;
 let e=time(ex).ok_or("UIP_TIME")?;let i=time(iss).ok_or("UIP_TIME")?;
 if !list(caps,cap,16)||!list(vs,ver,9)||!hex(ch,64)||!hex(ds,40)||!hex(ss,40)||!role(src)||!role(dst)||src==dst||!id(k)||!id(t)||e<=i||e-i>300000{return Err("UIP_INVALID")}
 Ok(format!(r#"{{"body":{{"capabilities":"{}","challenge":"{}","destination":"{}","destinationSha":"{}","expiresAt":{},"issuedAt":{},"keyId":"{}","source":"{}","sourceSha":"{}","tenant":"{}","version":"sovereign-uip/v1","versions":"{}"}},"domain":"sovereign-cia/v1","kind":"uip-hello"}}"#,caps,ch,dst,ds,e,i,k,src,ss,t,vs))
}
fn main(){let a:Vec<String>=std::env::args().skip(1).collect();match encode(&a){Ok(s)=>print!("{}",s),Err(e)=>{eprintln!("{}",e);std::process::exit(2);}}}
