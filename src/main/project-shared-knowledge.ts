import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ProjectApiShare } from '../contracts/project-groups';
import { apiDefinition, apiSearchInput } from '../contracts/project-knowledge-apis';
import { projectDocumentSchema } from '../contracts/project-content';
import { taskIdSchema, type Result } from '../contracts/result';
import { getSavedRequest } from './http-client';
import { foldersById, linkedDocument, searchProjectApis, sharedFolderVisible, type KnowledgeHttpAccess } from './project-knowledge-apis';
import { readDocumentImage } from './project-knowledge-docs';

interface SharedKnowledgeDependencies {
  shares: () => Promise<ProjectApiShare[]>;
  projectName: (id:string) => Promise<string>;
  http: KnowledgeHttpAccess;
  invoke: (operation:'projectContent.getDocument'|'projectContent.resolveFile', input:unknown) => Promise<Result<unknown>>;
}

const textResult = (value:unknown) => ({content:[{type:'text' as const,text:JSON.stringify(value)}]});
const unavailable = () => new Error('该资源不在此项目当前获准读取的共享接口范围内。');
const source = {sourceProjectId:taskIdSchema};
const endpoint = {...source,apiId:z.uuid()};
const linked = {...endpoint,documentId:taskIdSchema};
const annotations = {readOnlyHint:true};

export function registerSharedKnowledge(server:McpServer, consumerProjectId:string, deps:SharedKnowledgeDependencies) {
  const incoming = async () => (await deps.shares()).filter(share =>
    share.consumerProjectId === consumerProjectId && share.sourceProjectId !== consumerProjectId);

  async function scope(sourceProjectId:string) {
    const rules = (await incoming()).filter(rule => rule.sourceProjectId === sourceProjectId);
    if (!rules.length) throw unavailable();
    const allowed = rules.some(rule => rule.folderIds === null) ? null : new Set(rules.flatMap(rule => rule.folderIds ?? []));
    return {store:await deps.http.read(sourceProjectId), allowed};
  }

  async function permittedApi(sourceProjectId:string, apiId:string) {
    const {store,allowed} = await scope(sourceProjectId);
    const entry = await getSavedRequest(store.requests,apiId).catch(() => { throw unavailable(); });
    const folders = foldersById(store);
    if (!entry || entry.kind === 'websocket' || !sharedFolderVisible(entry.folderId,folders,allowed)) throw unavailable();
    return apiDefinition(entry,folders);
  }

  async function checkLink(sourceProjectId:string, apiId:string, documentId:string) {
    const definition = await permittedApi(sourceProjectId,apiId);
    if (!definition.documentIds.includes(documentId)) throw unavailable();
  }

  async function loadDocument(input:{projectId?:string; id:string}) {
    const result = await deps.invoke('projectContent.getDocument',input);
    return result.ok ? {...result,value:projectDocumentSchema.parse(result.value)} : result;
  }

  server.registerTool('list_shared_api_sources',{
    description:'List backend projects that currently share read-only APIs with this project. Use sourceProjectId to search each source.',
    inputSchema:z.strictObject({}), annotations,
  },async () => {
    const ids = new Set((await incoming()).map(rule => rule.sourceProjectId));
    const sources = await Promise.all([...ids].map(async sourceProjectId => ({sourceProjectId,name:await deps.projectName(sourceProjectId)})));
    return textResult({sources});
  });

  server.registerTool('search_shared_apis',{
    description:'Search a backend project’s shared public API definitions by method, route, query or linked document. Folder grants apply to descendants. Results include api IDs used by get_shared_api.',
    inputSchema:apiSearchInput.extend(source), annotations,
  },async ({sourceProjectId,...query}) => {
    const {store,allowed} = await scope(sourceProjectId);
    const {items,total,nextOffset} = await searchProjectApis(store,query,allowed);
    return textResult({sourceProjectId,items,total,nextOffset});
  });

  server.registerTool('get_shared_api',{
    description:'Read one shared public API definition and its currently linked change or bug notes. Use get_shared_api_document for full text.',
    inputSchema:z.strictObject(endpoint), annotations,
  },async ({sourceProjectId,apiId}) => {
    const definition = await permittedApi(sourceProjectId,apiId);
    const documents = await Promise.all(definition.documentIds.map(id => linkedDocument(sourceProjectId,id,loadDocument)));
    return textResult({sourceProjectId,...definition,documents:documents.filter(doc => doc !== null)});
  });

  server.registerTool('get_shared_api_document',{
    description:'Read the full Markdown and attachment metadata of a document currently linked to this shared API.',
    inputSchema:z.strictObject(linked), annotations,
  },async ({sourceProjectId,apiId,documentId}) => {
    await checkLink(sourceProjectId,apiId,documentId);
    const result = await loadDocument({projectId:sourceProjectId,id:documentId});
    if (!result.ok || result.value.projectId !== sourceProjectId) throw unavailable();
    const doc = result.value;
    return textResult({...doc,category:doc.category ?? 'general'});
  });

  server.registerTool('get_shared_api_image',{
    description:'Read a PNG/JPEG diagram (up to 2 MiB) attached to a document currently linked to this shared API.',
    inputSchema:z.strictObject({...linked,attachmentId:taskIdSchema}), annotations,
  },async ({sourceProjectId,apiId,documentId,attachmentId}) => {
    await checkLink(sourceProjectId,apiId,documentId);
    return readDocumentImage(sourceProjectId,documentId,attachmentId,deps.invoke);
  });
}
