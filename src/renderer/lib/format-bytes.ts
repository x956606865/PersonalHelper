export function bytes(value: number) {
  const units = ['B','KiB','MiB','GiB','TiB'];
  let index=0;
  while (value>=1024 && index<units.length-1) { value/=1024; index++; }
  return value.toLocaleString('zh-CN',{maximumFractionDigits:index && value<100 ? 1 : 0})+' '+units[index];
}
