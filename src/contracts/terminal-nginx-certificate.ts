import {z} from 'zod';
import {nginxDomainSchema as domain} from './terminal-nginx';

export const nginxCertificateOperation = z.discriminatedUnion('action', [
  z.object({action:z.literal('install'),domain}),
  z.object({action:z.literal('issue'),domain,email:z.email('请输入有效的联系邮箱。').max(254)}),
  z.object({action:z.literal('renew'),domain}),
]);
export type NginxCertificateOperation = z.infer<typeof nginxCertificateOperation>;
export type NginxCertificateStatus = {
  installed:boolean; available:boolean; certificate:string; key:string;
  served?:{issuer:string;expires:string}; servedIssue?:string;
  issuer?:string; expires?:string; installCommand?:string; inspectionIssue?:string;
};
