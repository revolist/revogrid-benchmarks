import { defineCustomElements } from '@revolist/revogrid/loader';
await defineCustomElements();
const grid = document.querySelector('#orders');
await grid.componentOnReady();
grid.rowSize = 24;
grid.columns = [
  { prop:'id', name:'Order', pin:'colPinStart', size:110, readonly:true },
  { prop:'status', name:'Status', size:105, filter:true },
  { prop:'quantity', name:'Quantity', size:105 },
  { prop:'rank', name:'Priority', size:105, sortable:true },
  { prop:'revision', name:'Revision', size:105 },
  ...Array.from({ length: 10 }, (_, col) => ({ prop:`note${col}`, name:`Detail ${col+1}`, size:120 })),
];
grid.filter = { collection:{ status:{type:'eq',value:'open'} } };
window.grid = grid;
window.snapshot = (count, revision) => {
  const rows = [];
  for (let i=0;i<count;i++) {
    const id = revision % 2 ? count-i-1 : i;
    const row = { id, status: (id+revision)%4===0?'open':'closed', quantity:id%50+revision, rank:(id*17+revision*13)%count, revision };
    for (let col=0;col<10;col++) row[`note${col}`] = `${id}-${col}-r${revision}`;
    rows.push(row);
  }
  return rows;
};
