export interface SystemService {
  unit:string;
  load:string;
  active:string;
  sub:string;
  description:string;
}

export const serviceActions=['start','restart','stop'] as const;
export type ServiceAction=typeof serviceActions[number];
export type ServiceActionResult='done'|'password'|'retryPassword';
