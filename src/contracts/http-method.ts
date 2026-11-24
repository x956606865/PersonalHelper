export const httpMethods=['GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS'] as const;
export type HttpMethod=typeof httpMethods[number];

export function allowsHttpBody(method:HttpMethod){
  return method!=='GET' && method!=='HEAD';
}
