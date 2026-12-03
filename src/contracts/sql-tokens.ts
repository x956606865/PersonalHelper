// PostgreSQL quotes and comments can contain statement delimiters.
export function* sqlTokens(sql:string){
  const sqlToken=/(?<comment>--[^\r\n]*|\/\*)|(?<literal>(?:[Ee]'(?:\\[\s\S]|''|[^'\\])*(?:'|$))|'(?:''|[^'])*(?:'|$)|(?<tag>\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$)[\s\S]*?(?:\k<tag>|$))|(?<identifier>"(?:""|[^"])*(?:"|$)|[\p{L}_][\p{L}\p{N}_$]*)|\S/gu;
  let match:RegExpExecArray|null;
  while((match=sqlToken.exec(sql))!==null){
    const start=match.index;
    if(match[0]==='/*'){
      // PostgreSQL permits block comments inside block comments.
      const boundary=/\/\*|\*\//g;
      boundary.lastIndex=sqlToken.lastIndex;
      let depth=1;
      while(depth){
        const next=boundary.exec(sql);
        if(!next)break;
        depth+=next[0]==='/*'?1:-1;
      }
      sqlToken.lastIndex=depth?sql.length:boundary.lastIndex;
    }
    yield {raw:sql.slice(start,sqlToken.lastIndex),start,end:sqlToken.lastIndex,
      comment:!!match.groups?.comment,identifier:!!match.groups?.identifier};
  }
}
