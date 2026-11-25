export interface DiskMount {
  path:string;
  total:number;
  available:number;
}
export interface DirectoryUsage {
  name:string;
  bytes:number;
}
export interface DiskScan {
  directories:DirectoryUsage[];
  partial:boolean;
}
