import {credentialCookieName} from '../contracts/http-environment';

// Cookie headers are masked in full. Only credentials need their bare values
// removed from unrelated fields such as a response echo or a redirect URL.
export function collectCookieSecret(secrets:Set<string>,name:string,value:string,httpOnly=false){
  if(!value)return;
  if(httpOnly || credentialCookieName(name))secrets.add(value);
}
