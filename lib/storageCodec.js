// Match @upstash/redis automatic decoding, including noncanonical numbers.
// Reject unsafe nested integers rather than silently changing migrated data.
export function storageValue(value){
 if(typeof value==='string'){
  try{const parsed=JSON.parse(value);if(typeof parsed!=='number'||parsed.toString()===value)value=parsed;}catch{}
 }
 const text=JSON.stringify(value);if(text===undefined||Buffer.byteLength(text)>8*1024*1024)throw Error('Invalid Café storage value');
 const copy=JSON.parse(text);let count=0;
 const visit=(item,depth)=>{if(++count>200000||depth>60)throw Error('Café storage value is too large');if(typeof item==='number'&&(!Number.isFinite(item)||Number.isInteger(item)&&!Number.isSafeInteger(item)))throw Error('Café storage precision exceeded');if(item&&typeof item==='object')for(const nested of Object.values(item))visit(nested,depth+1);};visit(copy,0);return copy;
}
