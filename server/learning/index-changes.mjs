const pending=new Map();
let revision=0;
export function pageChanged(directory,page) {
  if(!pending.has(directory)) pending.set(directory,new Map());
  pending.get(directory).set(page,++revision);
}
export function pageVersion(directory,page) { return pending.get(directory)?.get(page); }
export function markIndexed(directory,page,version) {
  const changes=pending.get(directory);
  if(!changes || changes.get(page)!==version) return;
  changes.delete(page);
  if(!changes.size)pending.delete(directory);
}
export function changesInRange(directory,start,end) {
  return [...(pending.get(directory)?.keys()??[])].filter(p=>p>=start && p<=end).sort((a,b)=>a-b);
}
