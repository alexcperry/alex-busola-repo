/** Common endonyms are text equivalences, never inventory or route inference. */
export function canonicalCityText(value:string):string {
 return value.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase()
  .replace(/\b(?:lisboa|lisbonne|lissabon)\b/g,'lisbon').replace(/\b(?:milano|mailand)\b/g,'milan')
  .replace(/\b(?:roma|rom)\b/g,'rome').replace(/\b(?:wien|vienne)\b/g,'vienna')
  .replace(/\bmunchen\b/g,'munich').replace(/\bpraha\b/g,'prague').replace(/\bwarszawa\b/g,'warsaw')
  .replace(/\bfirenze\b/g,'florence').replace(/\b(?:bruxelles|brussel)\b/g,'brussels');
}
