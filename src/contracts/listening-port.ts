export interface ListeningPort {
  address: string;
  port: number;
  process: string | null;
  pid: number | null;
}
