// Dependency-free C++17 canonical ASCII discovery encoder.
#include <algorithm>
#include <array>
#include <charconv>
#include <cstdint>
#include <iostream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>
namespace uip {
using S=std::string_view;
constexpr std::array<S,17> roles={"goliath-os","cerberus","toepaera","kratt-prime","omega","jackbot","prometheus","genesis","rastik","pandora","frame-9","steel","aura","ether-net9","koljat","observatory","nexus-omnilink"};
bool low(char c){return c>='a'&&c<='z';}
bool digit(char c){return c>='0'&&c<='9';}
bool alnum(char c){return low(c)||(c>='A'&&c<='Z')||digit(c);}
bool role(S s){return std::find(roles.begin(),roles.end(),s)!=roles.end();}
bool id(S s){return !s.empty()&&s.size()<=128&&alnum(s.front())&&std::all_of(s.begin(),s.end(),[](char c){return alnum(c)||S("._:-").find(c)!=S::npos;});}
bool hex(S s,size_t n){return s.size()==n&&std::all_of(s.begin(),s.end(),[](char c){return digit(c)||(c>='a'&&c<='f');});}
bool cap(S s){return !s.empty()&&s.size()<=64&&low(s.front())&&std::all_of(s.begin(),s.end(),[](char c){return low(c)||digit(c)||c=='.'||c=='-';});}
bool ver(S s){return s.size()==1&&s.front()>='1'&&s.front()<='9';}
bool list(S s,bool(*p)(S),size_t n){S prev;size_t count=0;for(;;){auto pos=s.find(',');auto v=s.substr(0,pos);if(++count>n||!p(v)||(count>1&&prev>=v))return false;if(pos==S::npos)return true;prev=v;s.remove_prefix(pos+1);}}
uint64_t time(S s){uint64_t v=0;if(s.empty()||s.size()>13||(s.size()>1&&s.front()=='0')||!std::all_of(s.begin(),s.end(),digit))throw std::invalid_argument("UIP_TIME");auto r=std::from_chars(s.data(),s.data()+s.size(),v);if(r.ec!=std::errc()||r.ptr!=s.data()+s.size())throw std::invalid_argument("UIP_TIME");return v;}
std::string encode(const std::vector<std::string>& a){
 if(a.size()!=11)throw std::invalid_argument("UIP_ARGUMENTS");
 auto e=time(a[4]),i=time(a[5]);
 if(!list(a[0],cap,16)||!hex(a[1],64)||!role(a[2])||!hex(a[3],40)||!id(a[6])||!role(a[7])||!hex(a[8],40)||!id(a[9])||!list(a[10],ver,9)||a[2]==a[7]||e<=i||e-i>300000)throw std::invalid_argument("UIP_INVALID");
 return "{\"body\":{\"capabilities\":\""+a[0]+"\",\"challenge\":\""+a[1]+"\",\"destination\":\""+a[2]+"\",\"destinationSha\":\""+a[3]+"\",\"expiresAt\":"+std::to_string(e)+",\"issuedAt\":"+std::to_string(i)+",\"keyId\":\""+a[6]+"\",\"source\":\""+a[7]+"\",\"sourceSha\":\""+a[8]+"\",\"tenant\":\""+a[9]+"\",\"version\":\"sovereign-uip/v1\",\"versions\":\""+a[10]+"\"},\"domain\":\"sovereign-cia/v1\",\"kind\":\"uip-hello\"}";
}
}
int main(int argc,char** argv){try{std::vector<std::string> a(argv+1,argv+argc);std::cout<<uip::encode(a);return 0;}catch(const std::exception& e){std::cerr<<e.what()<<'\n';return 2;}}
