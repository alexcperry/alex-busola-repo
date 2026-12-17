import {parse} from 'parse5';
import {explicitAmount} from './web-price-evidence';

type Node={tagName?:string;value?:string;attrs?:{name:string;value:string}[];childNodes?:Node[]};
export interface PublicTablePrice {
 ref:string;amount:number;currency:string;rowText:string;label:string;
 binding:{table:number;row:number;column:number;header:string;value:string;label:string};
}
const clean=(value:string)=>value.replace(/\s+/g,' ').trim();
const attr=(node:Node,name:string)=>node.attrs?.find(value=>value.name===name)?.value;
const hidden=(node:Node)=>node.attrs?.some(value=>value.name==='hidden'||value.name==='aria-hidden'&&value.value==='true'||value.name==='style'&&/display\s*:\s*none|visibility\s*:\s*hidden/i.test(value.value));
function text(node:Node):string {
 if(hidden(node)||['script','style','template','noscript','del','s'].includes(node.tagName??''))return '';
 return node.value??(node.childNodes??[]).map(text).join(' ');
}
const codes=new Set(Intl.supportedValuesOf('currency'));
function currency(value:string,selected?:string):string|null {
 const upper=clean(value).toUpperCase();
 if(codes.has(upper))return upper;
 return ({'€':'EUR','EURO':'EUR','EUROS':'EUR','EURS':'EUR','£':'GBP','KČ':'CZK','ZŁ':'PLN','FT':'HUF','US$':'USD','C$':'CAD','A$':'AUD'} as Record<string,string>)[upper]??(upper==='$'&&selected&&codes.has(selected)?selected:null);
}
/** Bind a numeric cell to its actual column's currency header. No model amounts,
 * exchange rates, scripts, cookies or network requests are involved. */
export function publicTablePrices(html:string,selectedCurrency?:string):PublicTablePrice[] {
 const root=parse(html.slice(0,1250000)) as unknown as Node,tables:Node[]=[];
 const walk=(node:Node)=>{if(hidden(node))return;if(node.tagName==='table')tables.push(node);for(const child of node.childNodes??[])walk(child);};walk(root);
 const result:PublicTablePrice[]=[];
 for(const [tableIndex,table] of tables.slice(0,24).entries()){
  const rows:Node[]=[],hiddenRows=new Set<Node>();
  const visit=(node:Node,masked=false)=>{if(node!==table&&node.tagName==='table')return;const invisible=masked||!!hidden(node);if(node.tagName==='tr'){rows.push(node);if(invisible)hiddenRows.add(node);return;}for(const child of node.childNodes??[])visit(child,invisible);};visit(table);
  if(rows.length>80)continue;
  type Cell={text:string;row:number;column:number;hidden:boolean};
  const grid:Cell[][]=[],rawRows:string[]=[];let invalid=false;
  for(const [rowIndex,row] of rows.entries()){
   grid[rowIndex]??=[];let column=0;const cells=(row.childNodes??[]).filter(node=>['td','th'].includes(node.tagName??''));
   rawRows[rowIndex]=clean(cells.map(text).join(' '));
   for(const node of cells){
    while(grid[rowIndex][column])column++;
    const rowSpan=Number(attr(node,'rowspan')??1),colSpan=Number(attr(node,'colspan')??1);
    if(!Number.isInteger(rowSpan)||!Number.isInteger(colSpan)||rowSpan<1||colSpan<1||rowSpan>20||colSpan>20||column+colSpan>24||rowIndex+rowSpan>rows.length){invalid=true;break;}
    const cell={text:clean(text(node)),row:rowIndex,column,hidden:hiddenRows.has(row)||!!hidden(node)};
    for(let r=rowIndex;r<rowIndex+rowSpan;r++)for(let c=column;c<column+colSpan;c++){
     grid[r]??=[];if(grid[r][c])invalid=true;grid[r][c]=cell;
    }
    column+=colSpan;
   }
   if(invalid)break;
  }
  if(invalid)continue;
  for(const [r,row] of grid.entries())for(const [c,cell] of row.entries()){
   if(!cell||cell.hidden||cell.row!==r||cell.column!==c||cell.text.length>35)continue;
   const raw=cell.text.replace(/[,\.]\s*[-–]$/,'');
   if(!/^[0-9][0-9\s.,]*$/.test(raw))continue;
   let header:Cell|undefined,code:string|null=null;
   for(let prior=r-1;prior>=0;prior--){const candidate=grid[prior]?.[c];if(candidate&&!candidate.hidden&&(code=currency(candidate.text,selectedCurrency))){header=candidate;break;}}
   if(!header||!code)continue;
   const amount=explicitAmount(raw,code);if(amount===null)continue;
   let label='';for(let left=c-1;left>=0;left--){const value=row[left]?.hidden?'':row[left]?.text??'';if(value&&!currency(value,selectedCurrency)&&!/^[-\d\s.,]+$/.test(value)){label=value;break;}}
   const rowText=rawRows[r];if(!label||!rowText||rowText.length>450)continue;
   result.push({ref:`t${tableIndex}:r${r}:c${c}`,amount,currency:code,rowText,label,binding:{table:tableIndex,row:r,column:c,header:header.text,value:cell.text,label}});
   if(result.length>=32)return result;
  }
 }
 return result;
}
