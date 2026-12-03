import {grantTableDocument,grantTableId,grantTableSummary} from '../core/database-grant-table';
import type {DatabaseHost} from './database';
import { success } from '../contracts/result';
import type { Result } from '../contracts/result';
import type {
  ApplyTableCommandInput,
  CreateTableInput,
  SaveTableTemplateInput,
  UpdateTableMetaInput,
} from '../contracts/tables';
import { validateTablesInput } from '../contracts/tables-wire';
import type { TablesOperation } from '../contracts/tables-wire';
import type { TablesStore } from './tables-store';

function safeHttpUrl(raw: string): string | null {
  try {
    const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export class TablesHost {
  private readonly grants?:Pick<DatabaseHost,'grantTableStats'|'grantTableRows'>;
  private readonly store: TablesStore;
  private readonly writeClipboard: (text: string) => void;
  private readonly openExternal: (url: string) => Promise<void>;
  private readonly onChanged: () => void;

  constructor(deps: {
    grants?:Pick<DatabaseHost,'grantTableStats'|'grantTableRows'>;
    store: TablesStore;
    writeClipboard?: (text: string) => void;
    openExternal: (url: string) => Promise<void>;
    onChanged: () => void;
  }) {
    this.store = deps.store;
    this.grants=deps.grants;
    this.writeClipboard = deps.writeClipboard ?? (() => {});
    this.openExternal = deps.openExternal;
    this.onChanged = deps.onChanged;
  }

  async request(operation: TablesOperation, input: unknown): Promise<Result<unknown>> {
    const validated = validateTablesInput(operation, input);
    if (!validated.ok) return validated;

    if (typeof validated.value==='object' && validated.value!==null && 'tableId' in validated.value && validated.value.tableId===grantTableId && this.grants){
      if(operation==='tables.get')return success(grantTableDocument(this.grants.grantTableRows()));
      if(operation==='tables.history')return success({canUndo:false,canRedo:false});
      return {ok:false,error:{code:'VALIDATION_ERROR',writeOutcome:'not_committed',message:'系统表由工作台维护，只能读取。',issues:[]}};
    }
    switch (operation) {
      case 'tables.list': {
        const list=await this.store.list();
        if(!this.grants)return success(list);
        const {count,updated}=this.grants.grantTableStats();
        return success([...list,grantTableSummary(count,updated)]);
      }
      case 'tables.get': {
        const { tableId } = validated.value as { tableId: string };
        return this.store.get(tableId);
      }
      case 'tables.create': {
        const res = await this.store.create(validated.value as CreateTableInput);
        if (res.ok) this.onChanged();
        return res;
      }
      case 'tables.updateMeta': {
        const res = await this.store.updateMeta(validated.value as UpdateTableMetaInput);
        if (res.ok) this.onChanged();
        return res;
      }
      case 'tables.duplicate': {
        const { tableId } = validated.value as { tableId: string };
        const res = await this.store.duplicate(tableId);
        if (res.ok) this.onChanged();
        return res;
      }
      case 'tables.remove': {
        const { tableId } = validated.value as { tableId: string };
        const res = await this.store.remove(tableId);
        if (res.ok) this.onChanged();
        return res;
      }
      case 'tables.apply': {
        const { tableId, command } = validated.value as ApplyTableCommandInput;
        const res = await this.store.apply(tableId, command);
        if (res.ok) this.onChanged();
        return res;
      }
      case 'tables.undo': {
        const { tableId } = validated.value as { tableId: string };
        const res = await this.store.undo(tableId);
        if (res.ok) this.onChanged();
        return res;
      }
      case 'tables.redo': {
        const { tableId } = validated.value as { tableId: string };
        const res = await this.store.redo(tableId);
        if (res.ok) this.onChanged();
        return res;
      }
      case 'tables.history': {
        const { tableId } = validated.value as { tableId: string };
        return this.store.history(tableId);
      }
      case 'tables.listTemplates':
        return success(await this.store.listTemplates());
      case 'tables.saveTemplate': {
        const res = await this.store.saveTemplate(validated.value as SaveTableTemplateInput);
        if (res.ok) this.onChanged();
        return res;
      }
      case 'tables.deleteTemplate': {
        const { templateId } = validated.value as { templateId: string };
        const res = await this.store.deleteTemplate(templateId);
        if (res.ok) this.onChanged();
        return res;
      }
      case 'tables.copyText': {
        const { text } = validated.value as { text: string };
        try {
          this.writeClipboard(text);
          return success(null);
        } catch {
          return { ok: false, error: { code: 'FILE_OPERATION_FAILED', writeOutcome: 'not_committed', message: '无法写入系统剪贴板。' } };
        }
      }
      case 'tables.openLink': {
        const { url } = validated.value as { url: string };
        const target = safeHttpUrl(url);
        if (!target) {
          return {
            ok: false,
            error: {
              code: 'VALIDATION_ERROR',
              writeOutcome: 'not_committed',
              message: '仅支持打开 HTTP 或 HTTPS 网页链接。',
              issues: [{ field: 'url', message: '无效的链接协议' }],
            },
          };
        }
        try {
          await this.openExternal(target);
          return success(null);
        } catch {
          return { ok: false, error: { code: 'FILE_OPERATION_FAILED', writeOutcome: 'not_committed', message: '无法在默认浏览器中打开此链接。' } };
        }
      }
    }
  }
}
