import { app, BrowserWindow, Notification } from 'electron';
import type { ToolApproval } from '../contracts/ai';
import type { ApprovalReminderEvent } from '../contracts/terminal';

interface Pending {
  window:BrowserWindow;
  approval:ToolApproval;
  tabTitle?:string;
  viewing:boolean;
  notified:boolean;
  notification?:Notification;
}

// The settings host permits one pending approval. The ticket remains the identity until it settles.
export class AgentApprovalReminder {
  private pending?:Pending;

  begin(window:BrowserWindow, approval:ToolApproval) {
    this.pending = {window,approval,viewing:false,notified:false};
  }

  owns(window:BrowserWindow,ticket:string) {
    return this.pending?.window === window && this.pending.approval.ticket === ticket;
  }

  end(ticket:string) {
    if (this.pending?.approval.ticket !== ticket) return;
    const previous = this.pending;
    this.pending = undefined;
    previous.notification?.close();
  }

  visibility(window:BrowserWindow,ticket:string,title:string,viewing:boolean) {
    const p = this.pending;
    if (!p || p.window !== window || p.approval.ticket !== ticket) return;
    p.tabTitle = title;
    p.viewing = viewing;
    this.notify();
  }

  notify() {
    const p = this.pending;
    if (!p?.tabTitle || p.notified || p.window.isDestroyed()) return;
    const active = app.isActive();
    if (active && p.window.isFocused() && p.viewing) return;
    p.notified = true;
    const title = p.tabTitle + ' · Agent 待确认';
    const body = {command:'请求运行命令',patch:'请求修改文件',search:'请求联网搜索'}[p.approval.kind];
    const ticket = p.approval.ticket;
    const send = (event:ApprovalReminderEvent) => p.window.webContents.send('terminal:approval-reminder',event);
    if (active) {
      send({kind:'workbench',ticket,text:p.tabTitle + ' · Agent ' + body});
      return;
    }
    const notice = new Notification({title,body,actions:[{type:'button',text:'查看请求'}]});
    p.notification = notice;
    const reveal = () => {
      if (this.pending !== p || p.notification !== notice || p.window.isDestroyed()) return;
      p.notification = undefined;
      if (p.window.isMinimized()) p.window.restore();
      p.window.show();
      app.focus({steal:true});
      p.window.focus();
      send({kind:'open',ticket});
    };
    notice.once('click',reveal);
    notice.once('action',reveal);
    notice.show();
  }
}
