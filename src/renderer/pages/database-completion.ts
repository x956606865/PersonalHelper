// Resolve qualified identifiers in simple SELECTs. Strings and comments never introduce relations.
import {sqlTokens} from '../../contracts/sql-tokens';

interface Token {raw:string;start:number;end:number;identifier?:string}
function identifier(raw:string){
  return raw.startsWith('"')?raw.slice(1).replace(/"$/,'').replaceAll('""','"'):raw.toLowerCase();
}
// A quote opened while editing may make the lexer include the rest of the draft.
function completionEnd(sql:string,token:Token,caret:number){
  if(!token.raw.startsWith('"'))return token.end;
  if(!/^"(?:[^"]|"")*"$/u.test(token.raw))return caret;
  // An opening quote on the next identifier can look like the missing closing quote.
  const suffix=sql.slice(caret,token.end-1);
  if(/[^\p{L}\p{N}_$"]/u.test(suffix) && /^[\p{L}\p{N}_$]/u.test(sql.slice(token.end,token.end+2)))return caret;
  return token.end;
}
function keyword(t:Token|undefined,word:string){return t?.raw.toLowerCase()===word;}
function relationStart(t:Token|undefined){return keyword(t,'from') || keyword(t,'join');}

export interface SqlCompletion {
  schema:string;table?:string;prefix:string;quoted:boolean;start:number;end:number;
}
export function completionAt(sql:string,caret:number):SqlCompletion|undefined{
  const tokens:Token[]=[];
  let index=0;
  for(const token of sqlTokens(sql)){
    const {raw,start,end}=token;
    if(token.comment){
      if(start<caret && caret<=end)return;
      continue;
    }
    if(raw===';'){
      if(start>=caret)break;
      tokens.length=0;index=0;continue;
    }
    tokens.push({raw,start,end,identifier:token.identifier?identifier(raw):undefined});
    if(start<caret)index=tokens.length;
  }
  let last=tokens[index-1],prefix='',start=caret,end=caret,quoted=false;
  if(last?.identifier!==undefined && last.end>=caret){
    start=last.start;end=completionEnd(sql,last,caret);quoted=last.raw.startsWith('"');prefix=identifier(sql.slice(start,caret));
    index--;last=tokens[index-1];
  }else if(tokens[index]?.identifier!==undefined && tokens[index]?.start===caret){
    end=completionEnd(sql,tokens[index]!,caret);quoted=tokens[index]!.raw.startsWith('"');
  }
  if(last?.raw!=='.' || last.end!==start)return;
  const qualifier=tokens[index-2]?.identifier;
  if(!qualifier)return;
  const range={prefix,quoted,start,end};
  if(relationStart(tokens[index-3]))return {schema:qualifier,...range};

  // A separate SELECT (including UNION arms or a nested SELECT) owns its aliases.
  // Limit inference to an unambiguous SELECT block for this first version.
  if(tokens.filter(t=>keyword(t,'select')).length!==1)return;
  for(let i=0;i<tokens.length;i++){
    if(!relationStart(tokens[i]) || tokens[i+2]?.raw!=='.')continue;
    const schema=tokens[i+1]?.identifier,table=tokens[i+3]?.identifier;
    if(!schema || !table)continue;
    const next=tokens[i+4];
    const alias=keyword(next,'as')?tokens[i+5]?.identifier:
      next && !/^(where|join|inner|outer|left|right|full|cross|on|group|order|having|limit|offset|fetch|for|window|using)$/i.test(next.raw)?next.identifier:undefined;
    if((alias ?? table)===qualifier)return {schema,table,...range};
  }
}
export function insertionFor(name:string,quoted:boolean){
  return !quoted && /^[a-z_][a-z0-9_$]*$/.test(name)?name:'"'+name.replaceAll('"','""')+'"';
}
