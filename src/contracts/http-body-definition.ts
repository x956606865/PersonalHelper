import {z} from 'zod';

const scalar=z.union([z.string(),z.number(),z.boolean(),z.null()]);
type Scalar=z.infer<typeof scalar>;
const kinds=z.enum(['object','array','string','integer','number','boolean','null']);

export interface BodyDefinition {
  type:z.infer<typeof kinds>;
  fields?:{name:string;required:boolean;schema:BodyDefinition}[];
  items?:BodyDefinition;
  choices?:Scalar[];
  initial?:Scalar;
}

export const bodyDefinition:z.ZodType<BodyDefinition>=z.lazy(()=>z.object({
  type:kinds,
  fields:z.array(z.object({name:z.string(),required:z.boolean(),schema:bodyDefinition})).optional(),
  items:bodyDefinition.optional(),
  choices:z.array(scalar).optional(),
  initial:scalar.optional(),
}));

type Fields=Record<string,unknown>;

export function readBodyDefinition(raw:unknown,resolve:(raw:unknown)=>Fields):BodyDefinition {
  const visiting=new Set<Fields>();
  function read(schema:Fields):BodyDefinition {
    if(visiting.has(schema))throw new Error('该正文含递归引用');
    visiting.add(schema);
    if(schema.allOf || schema.oneOf || schema.anyOf)throw new Error('该正文使用组合类型');
    const types=Array.isArray(schema.type)?schema.type.filter(type=>type!=='null'):undefined;
    if(types && types.length>1)throw new Error('该正文包含多种可选类型');
    const type=kinds.parse(types?types[0]??'null':schema.type??(schema.properties?'object':schema.items?'array':undefined));
    const node:BodyDefinition={type};
    if(type==='object'){
      const required=Array.isArray(schema.required)?schema.required:[];
      node.fields=Object.entries(schema.properties??{}).flatMap(([name,value])=>{
        const property=resolve(value);
        return property.readOnly===true?[]:[{name,required:required.includes(name),schema:read(property)}];
      });
    }else if(type==='array'){
      if(schema.items)node.items=read(resolve(schema.items));
    }else{
      if(Array.isArray(schema.enum))node.choices=z.array(scalar).parse(schema.enum);
      const initial=[schema.const,schema.example,schema.default,node.choices?.[0]].find(value=>
        value!==undefined && (!node.choices?.length || node.choices.includes(value as Scalar)));
      if(initial!==undefined)node.initial=scalar.parse(initial);
    }
    visiting.delete(schema);
    return node;
  }
  return read(resolve(raw));
}
