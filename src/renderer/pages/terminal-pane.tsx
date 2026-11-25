import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Terminal, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import {sshLabel} from '../../contracts/ssh';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import type { DiagnosticLocation, TerminalBlockTarget } from '../../contracts/terminal';
import { diagnosticLinks } from './terminal-diagnostic-links';
import { CommandBlocks } from './terminal-blocks';
import { quoteShellArgument } from '../../contracts/terminal-shell-argument';
import type { SavedCommand } from './terminal-saved-commands';
import type {TransferTarget} from './terminal-files';
import { TerminalProgramInput } from './terminal-program-input';
import { TerminalCommandEditor } from './terminal-command-editor';
import type { TerminalAiTarget } from './terminal-block-question';
import type { ChatSelection } from '../chat/conversation';
import { TerminalBlockSurface } from './terminal-block-surface';
import { Icon } from '../components/icon';
import { Notice, useToast } from '../components/ui';
import { containerLabel } from '../../contracts/terminal-docker';
import { api } from '../lib/bridge';
import type { Pane, PaneRect } from './terminal-layout';

const light: ITheme = {
  background: '#fcfbfa', foreground: '#252326', cursor: '#9d3159', cursorAccent: '#fff',
  selectionBackground: '#e5c5d5', black: '#252326', red: '#ac2c38', green: '#376a42', yellow: '#885e1c',
  blue: '#335f9a', magenta: '#934c82', cyan: '#25696e', white: '#b4afb1', brightBlack: '#706a70',
  brightRed: '#bf3945', brightGreen: '#487a4d', brightYellow: '#956921', brightBlue: '#476fa9',
  brightMagenta: '#9f5a8e', brightCyan: '#387a80', brightWhite: '#d4ced1',
};
const dark: ITheme = {
  background: '#1c1b1e', foreground: '#eae6e8', cursor: '#e8a6be', cursorAccent: '#201c1f',
  selectionBackground: '#583944', black: '#39363a', red: '#f38f94', green: '#9fc599', yellow: '#e1bd83',
  blue: '#99b9e9', magenta: '#d9a4cd', cyan: '#8fc7c9', white: '#dbd6d8', brightBlack: '#928a91',
  brightRed: '#ffa5ad', brightGreen: '#b6dcad', brightYellow: '#f1d094', brightBlue: '#afccf5',
  brightMagenta: '#ecc0e4', brightCyan: '#a4dadb', brightWhite: '#fff9fc',
};
function shellTheme() {
  return getComputedStyle(document.documentElement).colorScheme === 'dark' ? dark : light;
}

export type UpdatePane = (id: string, patch: Partial<Pick<Pane, 'state' | 'title' | 'message' | 'remoteDirectory' | 'initialCommand' | 'pm2Home' | 'dockerContext'>>) => void;

const decorations = { matchBackground: '#967448', matchOverviewRuler: '#967448',
  activeMatchBackground: '#c5844e', activeMatchColorOverviewRuler: '#c5844e' };

export function TerminalPane({ moveHandle, openFiles, agentEntry, openAi, saveCommand, completed, jump, pane, rect, active, focused, focusAllowed, searching, name, fontFamily, fontSize, scrollback, update, restart, select, endSearch }: {
  moveHandle?:ReactNode;
  openFiles:(target:TransferTarget)=>void;
  agentEntry?: ReactNode; openAi: (target: TerminalAiTarget) => void;
  saveCommand: (command: string | SavedCommand) => void;
  completed: (blockId: number, elapsedMs: number, status: number) => void; jump?: TerminalBlockTarget;
  pane: Pane; rect: PaneRect; active: boolean; focused: boolean; focusAllowed: boolean; searching: boolean;
  name: string; fontFamily: string; fontSize: number; scrollback: number; update: UpdatePane; restart: () => void; select: () => void; endSearch: () => void;
}) {
  const {ssh,container}=pane;
  const environmentLabel = container ? containerLabel(container.host,container.context,container.name) : ssh && sshLabel(ssh);
  const reconnect=useRef<()=>void>(undefined);
  const { id, directoryFrom, cwd, approvalTicket } = pane;
  const onCompleted = useRef(completed);
  useLayoutEffect(() => { onCompleted.current = completed; }, [completed]);
  const editor = useRef<HTMLTextAreaElement>(null);
  const aiSelection = useRef<ChatSelection>(undefined);
  const remember = (selection: ChatSelection) => { aiSelection.current = selection; };
  const contextDraft = useRef<{ text: string; start: number; end: number; direction: HTMLTextAreaElement['selectionDirection'] }>(undefined);
  const [inlinePrompt, setInlinePrompt] = useState<number>();
  const finder = useRef<SearchAddon | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const blockInput = useRef<HTMLInputElement>(null);
  const blocks = useRef<CommandBlocks | null>(null);
  const [revision, setRevision] = useState(0);
  const [scope, setScope] = useState<number>();
  const [blockQuery, setBlockQuery] = useState('');
  const [hit, setHit] = useState(0);
  const [alternate, setAlternate] = useState(false);
  const [sshOffer,setSshOffer] = useState<{shell:string; command:string}>();
  const [nativeShell,setNativeShell] = useState(false);
  const answerSetup = useRef<(install:boolean)=>void>(undefined);
  const basicButton = useRef<HTMLButtonElement>(null);
  const prompt = blocks.current?.prompt;
  const starting = !!blocks.current?.starting;
  const docked = !nativeShell && !sshOffer && !approvalTicket && !alternate && (pane.state === 'starting' || pane.state === 'running') &&
    (starting || (!!prompt?.lastLine && inlinePrompt !== prompt.marker.id));
  useLayoutEffect(() => {
    const draft = contextDraft.current, field = editor.current;
    if (!docked || !draft || !field) return;
    field.value = draft.text;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.setSelectionRange(draft.start, draft.end, draft.direction);
    contextDraft.current = undefined;
  }, [docked]);
  const programPanel=useRef<HTMLDivElement>(null);
  const focusEntry = () => {
    const field=editor.current ?? programPanel.current?.querySelector<HTMLElement>('[data-prompt-entry]');
    if (field) field.focus(); else emulator.current?.focus();
  };
  const items = blocks.current?.items ?? [];
  const lastBlock=items.at(-1);
  const runningBlock=lastBlock?.status===undefined ? lastBlock : undefined;
  const block = items.find(item => item.id === scope);
  const scoped = !searching && !!block && !alternate;
  const hits = useMemo(() => scoped && block ? blocks.current!.matches(block, blockQuery) : [],
    [scoped, block, blockQuery, revision]);
  const [query, setQuery] = useState('');
  const [match, setMatch] = useState({ resultIndex: -1, resultCount: 0 });
  const host = useRef<HTMLDivElement>(null);
  const emulator = useRef<Terminal | null>(null);
  const initialOptions = useRef({ fontFamily, fontSize, scrollback });
  const fitPane = useRef<() => void>(undefined);
  const toast = useToast();
  const openDiagnostic = (cwd: string, location: DiagnosticLocation) => {
    focusEntry();
    if (environmentLabel) { toast('info',container ? '这是容器内的文件。' : '这是 SSH 主机上的文件。'); return; }
    void api.terminal?.openDiagnostic(cwd, location).catch(error => toast('error', String(error)));
  };

  useLayoutEffect(() => {
    const client = api.terminal;
    const element = host.current!;
    if (!client) {
      update(id, { state: 'failed', message: '当前窗口无法使用终端。' });
      return;
    }
    const openWebLink = (event: MouseEvent, url: string) => {
      if (event.button === 0 && event.metaKey && !term.hasSelection()) {
        void client.openWebLink(url).catch(error => toast('error', String(error)));
      }
    };
    const term = new Terminal({
      linkHandler: { activate: openWebLink },
      allowProposedApi: true, theme: shellTheme(), cursorBlink: true, lineHeight: 1.18,
      ...initialOptions.current, minimumContrastRatio: 4.5,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon(openWebLink));
    const resetSearch = () => {
      finder.current?.dispose();
      const search = new SearchAddon();
      term.loadAddon(search);
      finder.current = search;
      search.onDidChangeResults(setMatch);
    };
    resetSearch();
    let earlyInput = false;
    const history: CommandBlocks = new CommandBlocks(term, () => {
      if (earlyInput && history?.prompt) {
        setInlinePrompt(history.prompt.marker.id);
        earlyInput = false;
      }
      setRevision(n => n + 1);
    }, resetSearch, (...args) => onCompleted.current(...args));
    let remoteCwd=cwd;
    term.parser.registerOscHandler(9276,data=>{
      try { update(id,{pm2Home:new TextDecoder().decode(Uint8Array.from(atob(data),c=>c.charCodeAt(0))) || undefined}); } catch { /* Incomplete frame. */ }
      return true;
    });
    if (!container) term.parser.registerOscHandler(9274,value=>{update(id,{dockerContext:value || undefined});return true;});
    if (ssh || container) term.parser.registerOscHandler(9273, data => {
      try {
        const cwd=new TextDecoder().decode(Uint8Array.from(atob(data),c=>c.charCodeAt(0)));
        if (cwd.startsWith('/')) {remoteCwd=cwd;update(id,{remoteDirectory:cwd});}
      } catch { /* Ignore incomplete directory reports. */ }
      return true;
    });
    term.onKey(() => {
      if (!history || history.starting) return;
      if (history.prompt) setInlinePrompt(history.prompt.marker.id);
      else if (!ssh && !container && !history.items.length) earlyInput = true;
    });
    term.registerLinkProvider({ provideLinks(row, callback) {
      callback(diagnosticLinks(term, history, row, openDiagnostic));
    } });
    const stopHistory=history && client.onReadHistory(id,(directory,q)=>history.history(directory,q));
    blocks.current = history;
    term.buffer.onBufferChange(buffer => setAlternate(buffer.type === 'alternate'));
    term.open(element);
    term.textarea?.setAttribute('aria-label', container ? '容器 shell 输入' : '终端输入');
    emulator.current = term;
    let disposed = false;
    let live = false;
    let exited = false;
    const fitVisible = () => {
      if (!element.clientWidth || !element.clientHeight) return;
      const size = fit.proposeDimensions();
      if (size && (size.cols !== term.cols || size.rows !== term.rows)) {
        history.reflow(()=>fit.fit());
      }
    };
    fitPane.current = fitVisible;
    fitVisible();
    const report = (error: unknown) => { if (!disposed && !exited) toast('error', String(error)); };
    let setup:'probe'|'offer'|'declined'|'installing'|'reconnect'|'done' = 'probe';
    let reconnected = false;
    if ((ssh || container) && !approvalTicket) {
      const decide = (install:boolean) => {
        if (setup !== 'offer') return;
        setup = install ? 'installing' : 'declined';
        setSshOffer(undefined);
        term.options.disableStdin = false;
        if (!reconnected) term.focus();
        void client.write(id,install ? 'install\r' : '\r').catch(report);
      };
      answerSetup.current = decide;
      term.parser.registerOscHandler(9274, packet => {
        if (disposed || setup === 'done') return true;
        if (packet === 'ready' && (setup === 'probe' || setup === 'installing')) {
          setup = 'done';
          if (container) releaseInput();
        }
        else if (packet === 'native') { setup = 'done'; setNativeShell(true); setSshOffer(undefined); term.options.disableStdin=false; }
        else if (packet === 'installed' && setup === 'installing') setup = 'reconnect';
        else if (packet.startsWith('offer;') && setup === 'probe') {
          const match = /^offer;(bash|sh);([^\x00-\x1f]{1,160})$/.exec(packet);
          if (match) {
            setup = 'offer';
            if (reconnected) decide(false);
            else {
              term.options.disableStdin = true;
              setSshOffer({shell:match[1]!,command:match[2]!});
            }
          }
        }
        return true;
      });
    }
    let shellReady=!container || !!approvalTicket, pendingInput='';
    let quietPrompt: ReturnType<typeof setTimeout> | undefined;
    const flushInput=()=>{
      if(live && shellReady && pendingInput) {
        void client!.write(id,pendingInput).catch(report);
        pendingInput='';
      }
    };
    const releaseInput = () => {
      clearTimeout(quietPrompt);
      shellReady = true;
      flushInput();
    };
    if (container) term.parser.registerOscHandler(9275, value => {
      // Some shells (notably BusyBox ash) query the cursor position on startup.
      // Let xterm answer before delivering type-ahead; plain sh needs no reply.
      if (value === 'ready' && !shellReady) quietPrompt = setTimeout(releaseInput, 250);
      return true;
    });
    function attach(creation:Promise<void>,cols:number,rows:number) {
      void creation.then(() => {
        if (disposed || exited) return;
        live = true;
        flushInput();
        update(id, { state: 'running' });
        if (term.cols !== cols || term.rows !== rows) void client!.resize(id,term.cols,term.rows).catch(report);
      }, error => {
        if (disposed) return;
        term.options.disableStdin = true;
        update(id, { state:'failed', message:String(error instanceof Error ? error.message : error) });
      });
    }
    if (ssh) reconnect.current=()=>{
      if (live || !term.options.disableStdin) return;
      setup='probe';reconnected=false;exited=false;
      setNativeShell(false);setInlinePrompt(undefined);
      history?.clearShellPrompt();
      term.options.disableStdin=false;
      term.write('\x1b[?1049l\x1b[!p\r\n');
      update(id,{state:'starting',message:'',remoteDirectory:undefined});
      attach(client.createSsh(id,term.cols,term.rows,ssh,remoteCwd),term.cols,term.rows);
    };
    const unsubscribe = client.onEvent(event => {
      if (event.id !== id) return;
      if (event.type === 'data') { term.write(event.data); return; }
      exited = true;
      live = false;
      term.options.disableStdin = true;
      // Drain pending output first: the verified-install marker can arrive with the final SSH bytes.
      term.write('', () => {
        if (disposed) return;
        const draft=editor.current;
        if (ssh && draft && !contextDraft.current) contextDraft.current={text:draft.value,start:draft.selectionStart,end:draft.selectionEnd,direction:draft.selectionDirection};
        history?.finish(event.code);
        setSshOffer(undefined);
        if (ssh && setup === 'reconnect' && event.code === 78 && !reconnected) {
          reconnected = true;
          setup = 'probe';
          exited = false;
          term.options.disableStdin = false;
          update(id,{state:'starting'});
          attach(client.createSsh(id,term.cols,term.rows,ssh,cwd),term.cols,term.rows);
        } else update(id, { state:'exited', message:event.routeError ?? (ssh && !approvalTicket ? (event.code===255?'SSH 连接已断开':'SSH 会话已结束')+' · '+sshLabel(ssh) : '进程已退出（' + event.code + '）') });
      });
    });
    const {cols,rows} = term;
    attach(approvalTicket ? client.createForApproval(approvalTicket,id,cols,rows) : container ? client.dockerShell(container.source,container.token,container.id,id,cols,rows,cwd)
      : ssh ? client.createSsh(id,cols,rows,ssh,cwd) : client.create(id,cols,rows,directoryFrom,cwd),cols,rows);
    term.onData(data => {
      if (container && !shellReady && /^\x1b\[\d+;\d+R$/.test(data)) {
        // Keep the reply in its own write. Line editors may consume trailing
        // bytes in that read while decoding the terminal's escape sequence.
        void client.write(id, data).catch(report);
        return;
      }
      if (live && shellReady) void client.write(id,data).catch(report);
      else if(container && !exited) pendingInput+=data;
    });
    term.onBinary(data => { if (live) void client.writeBinary(id, data).catch(report); });
    term.onResize(({ cols, rows }) => { if (live) void client.resize(id, cols, rows).catch(report); });
    term.onTitleChange(title => update(id, { title: title.trim().slice(0, 160) }));
    const observer = new ResizeObserver(fitVisible);
    observer.observe(element);
    const updateTheme = () => { term.options.theme = shellTheme(); };
    const themes = new MutationObserver(updateTheme);
    themes.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)');
    prefersDark.addEventListener('change', updateTheme);
    return () => {
      disposed = true;
      clearTimeout(quietPrompt);
      reconnect.current=undefined;
      answerSetup.current = undefined;
      unsubscribe();
      observer.disconnect();
      themes.disconnect();
      prefersDark.removeEventListener('change', updateTheme);
      emulator.current = null;
      fitPane.current = undefined;
      finder.current = null;
      blocks.current = null;
      stopHistory?.();
      history?.dispose();
      term.dispose();
    };
  }, [id, directoryFrom, cwd, approvalTicket, ssh, container, update, toast]);

  useLayoutEffect(() => {
    const term = emulator.current;
    if (!term || !active) return;
    if (term.options.fontFamily !== fontFamily) term.options.fontFamily = fontFamily;
    if (term.options.fontSize !== fontSize) term.options.fontSize = fontSize;
    fitPane.current?.();
  }, [active, fontFamily, fontSize]);

  useLayoutEffect(() => {
    if (blocks.current) blocks.current.setLimit(scrollback);
    else if (emulator.current) emulator.current.options.scrollback = scrollback;
  }, [scrollback]);

  // Dialog cleanup restores the previous button before this returns focus to the terminal.
  useEffect(() => {
    if (!active || !focused || !focusAllowed) return;
    if (sshOffer) { basicButton.current?.focus(); return; }
    if (searching) { setScope(undefined); input.current?.focus(); input.current?.select(); }
    else if (scoped) blockInput.current?.focus();
    else focusEntry();
  }, [active, focused, focusAllowed, searching, scoped, docked, starting, sshOffer]);

  useLayoutEffect(() => {
    if (emulator.current) emulator.current.options.cursorInactiveStyle = docked ? 'none' : 'outline';
  }, [docked]);

  useEffect(() => {
    if (searching && query) {
      if (!alternate) blocks.current?.revealMatches(query);
      finder.current?.findNext(query, { decorations, incremental: true });
    }
    else finder.current?.clearDecorations();
  }, [searching, query, alternate, revision]);

  useEffect(() => {
    if (!scoped) return;
    const term = emulator.current;
    const match = hits[hit] ?? hits[0];
    if (!match) { term?.clearSelection(); return; }
    if (term && (match.y < term.buffer.normal.viewportY || match.y >= term.buffer.normal.viewportY + term.rows)) term.scrollToLine(match.y);
    term?.select(match.x, match.y, match.length);
  }, [hits, hit, scoped]);

  useLayoutEffect(() => { if (jump) setScope(undefined); }, [jump]);
  const closeBlockSearch = () => {
    setScope(undefined);
    emulator.current?.clearSelection();
    focusEntry();
  };
  const nextHit = (step: number) => {
    if (hits.length) setHit(index => (index + step + hits.length) % hits.length);
  };
  const find = (forward: boolean) => {
    if (!query) return;
    if (forward) finder.current?.findNext(query, { decorations });
    else finder.current?.findPrevious(query, { decorations });
  };
  const sendDraft = (text: string, afterCursor: number, key: string) => {
    const term = emulator.current;
    if (term && starting && !prompt?.lastLine) {
      term.input(key, true);
      return;
    }
    if (!term || !prompt || !editor.current || !docked) return;
    // Hand input ownership to the PTY before a foreground program can ask for it.
    setInlinePrompt(prompt.marker.id);
    term.scrollToBottom();
    term.focus();
    if (text) term.paste(text);
    term.input('\x1b[D'.repeat(afterCursor) + key, true);
  };
  const launchedAction=useRef(false);
  const actionInput=useRef<{marker:NonNullable<typeof prompt>['marker'];replies:Map<string,string>}>(undefined);
  useLayoutEffect(()=>{
    const action=pane.initialCommand;
    if(!action || launchedAction.current)return;
    if(nativeShell || pane.state==='failed' || pane.state==='exited'){
      launchedAction.current=true;
      update(id,{initialCommand:undefined});
      toast('error','新窗格未进入集成 shell，运维命令未运行。');
      return;
    }
    if(!docked || !prompt?.lastLine || pane.state!=='running' || ((ssh || container) && !pane.remoteDirectory))return;
    let cancelled=false;
    const location=(ssh || container)?Promise.resolve(pane.remoteDirectory):api.terminal!.workingDirectory(id);
    void location.then(actual=>{
      if(cancelled || launchedAction.current)return;
      launchedAction.current=true;
      update(id,{initialCommand:undefined});
      if(actual!==cwd){toast('error','新窗格工作目录与预览不同，运维命令未运行。');return;}
      if(action.replies.length)actionInput.current={marker:prompt.marker,replies:new Map(action.replies)};
      sendDraft(action.command,0,'\r');
    },()=>{
      if(cancelled)return;
      launchedAction.current=true;update(id,{initialCommand:undefined});toast('error','无法核对新窗格工作目录，运维命令未运行。');
    });
    return ()=>{cancelled=true;};
  },[pane.initialCommand,pane.state,pane.remoteDirectory,id,cwd,ssh,container,docked,prompt?.lastLine,nativeShell,toast,update]);
  const fillDraft = (command: string) => {
    const field = editor.current;
    if (!field) {
      contextDraft.current={text:command,start:command.length,end:command.length,direction:'none'};
      toast('info','返回命令行后将填入草稿。');
      return;
    }
    field.focus();
    field.select();
    document.execCommand('insertText', false, command);
  };
  const openAgent=async()=>{
    try {
      const cwd=environmentLabel ? pane.remoteDirectory : await api.terminal!.workingDirectory(id);
      if (!cwd) throw new Error('尚未取得当前工作目录。');
      openAi({kind:'agent',paneId:id,cwd,remotePane:environmentLabel ? id : undefined,remoteLabel:environmentLabel,container:!!container,
        conversation:{turns:[],selection:aiSelection.current},fill:fillDraft,remember});
    } catch(error) {toast('error',String(error));}
  };
  const agentButton=agentEntry || <button type="button" className="entry-ai-draft" disabled={pane.state!=='running' || (!!environmentLabel && !pane.remoteDirectory)}
    onMouseDown={e=>e.preventDefault()} onClick={e=>{e.stopPropagation();void openAgent();}}>
    <Icon name="chat" size={14}/>终端 Agent</button>;
  return <section className="terminal-pane" id={'pane-' + id} role="region" aria-label={name}
    style={{ left: rect.x + '%', top: rect.y + '%', width: rect.width + '%', height: rect.height + '%' }}
    data-session-id={id} data-focused={active && focused} data-state={pane.state} hidden={!active}
    onDragOver={event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = !container && focusAllowed && pane.state === 'running' ? 'copy' : 'none';
    }}
    onDrop={event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      const client = api.terminal, term = emulator.current;
      if (container || !client || !term || !focusAllowed || pane.state !== 'running') return;
      const files=Array.from(event.dataTransfer.files);
      if (!files.length) return;
      if (searching) endSearch();
      select();
      if (ssh) {
        if (!pane.remoteDirectory) {toast('info','尚未取得远端当前目录。');return;}
        const cwd=pane.remoteDirectory;
        void client.selectDroppedUploads(id,cwd,files).then(paths=>openFiles({pane:id,cwd,host:sshLabel(ssh),paths}),
          error=>toast('error',String(error)));
        return;
      }
      const paths=files.map(file=>client.pathForFile(file));
      if(paths.some(path=>!path)) return;
      const quoted = paths.map(quoteShellArgument).join(' ');
      if (editor.current) {
        editor.current.focus();
        editor.current.setRangeText(quoted, editor.current.selectionStart, editor.current.selectionEnd, 'end');
        editor.current.dispatchEvent(new Event('input', { bubbles: true }));
      } else {
        term.focus();
        term.paste(quoted);
      }
      // Finder can still own the macOS keyboard after the DOM drop has focused this pane.
      void client.focusWindow().catch(error => toast('error', String(error)));
    }}
    onKeyDownCapture={event => {
      if (!focusAllowed || event.nativeEvent.isComposing || event.key !== 'ArrowDown' || !event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return;
      const term = emulator.current;
      if (!term || term.buffer.active.type !== 'normal' || !searching) return;
      event.preventDefault();
      event.stopPropagation();
      endSearch();
      term.scrollToBottom();
      focusEntry();
    }}
    onFocusCapture={select} onPointerDownCapture={select}>
    {moveHandle}
    <TerminalBlockSurface saveCommand={saveCommand} openDiagnostic={openDiagnostic} jump={jump} term={emulator.current} history={blocks.current}
      focusEntry={focusEntry}
      onReedit={docked ? fillDraft : undefined}
      onAsk={docked ? (kind, block, conversation) => openAi({
        kind, block:environmentLabel ? {...block,remotePane:id} : block, remoteLabel:environmentLabel, container:!!container, conversation, fill:fillDraft, remember, destination:prompt?.directory,
      }) : undefined}
      composer={docked && <TerminalCommandEditor remote={environmentLabel} agentEntry={agentButton} editSavedCommand={saveCommand} term={emulator.current!} input={editor} paneId={id}
        runContextCommand={command => {
          const field = editor.current;
          if (!field) return;
          contextDraft.current = { text: field.value, start: field.selectionStart, end: field.selectionEnd, direction: field.selectionDirection };
          sendDraft(command, 0, '\r');
        }}
        ready={!!prompt?.lastLine && pane.state === 'running'} directory={prompt?.directory ?? '正在启动 zsh…'} branch={prompt?.branch}
        fontFamily={fontFamily} fontSize={fontSize} transfer={sendDraft} submit={text => sendDraft(text, 0, '\r')}/>}
      normal={!nativeShell && !alternate && !approvalTicket} enabled={!nativeShell && !approvalTicket && active && focusAllowed && !alternate && !searching} scope={scope} closeSearch={closeBlockSearch}
      searchBar={scoped && <div className="terminal-search block-search" role="search" aria-label="块内搜索">
        <span className="block-search-context" title={block.command}>{block.command}</span>
        <input ref={blockInput} value={blockQuery} aria-label="搜索当前块输出" placeholder="搜索当前块输出"
          onChange={e => { setBlockQuery(e.target.value); setHit(0); }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter') { e.preventDefault(); nextHit(e.shiftKey ? -1 : 1); }
            if (e.key === 'Escape') { e.preventDefault(); closeBlockSearch(); }
          }} />
        {blockQuery && <output>{hits.length ? (hit + 1) + '/' + hits.length : '无匹配'}</output>}
        <button type="button" className="terminal-icon" aria-label="关闭块内搜索" onClick={closeBlockSearch}><Icon name="x" size={14} /></button>
      </div>}
      onSearch={chosen => {
        blocks.current?.expand(chosen);
        setScope(chosen.id); setHit(0); setBlockQuery('');
        blockInput.current?.focus();
      }}>
      <div className="terminal-emulator" ref={host} />
    </TerminalBlockSurface>
    {emulator.current && pane.state==='running' && !alternate && !searching && !scoped && (approvalTicket || runningBlock) &&
      <TerminalProgramInput key={approvalTicket ?? runningBlock!.id} term={emulator.current} panel={programPanel}
        replies={actionInput.current && runningBlock?.prompt===actionInput.current.marker ? actionInput.current.replies : undefined}
        focused={active && focused && focusAllowed} start={()=>{
          if (approvalTicket) return 0;
          if (runningBlock && runningBlock.status===undefined && blocks.current?.items.at(-1)===runningBlock) return Math.max(0,runningBlock.header.line+1);
        }}/>}
    {searching && <div className="terminal-search" role="search" onKeyDown={event => {
      if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); endSearch(); }
    }}>
      <Icon name="search" size={14} />
      <input ref={input} aria-label="搜索终端输出" placeholder="搜索终端输出" value={query}
        onChange={event => setQuery(event.target.value)} onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Enter') { event.preventDefault(); find(!event.shiftKey); }
        }} />
      {query && <output aria-label="匹配项">{match.resultCount ? (match.resultIndex + 1) + '/' + match.resultCount : '无匹配'}</output>}
      <button className="terminal-icon" aria-label="上一个匹配项" title="上一个匹配项（⇧↩）" disabled={!match.resultCount}
        onClick={() => find(false)}><Icon name="chevronUp" size={14} /></button>
      <button className="terminal-icon" aria-label="下一个匹配项" title="下一个匹配项（↩）" disabled={!match.resultCount}
        onClick={() => find(true)}><Icon name="chevronDown" size={14} /></button>
      <button className="terminal-icon" aria-label="关闭搜索" title="关闭搜索（Esc）" onClick={endSearch}><Icon name="x" size={14} /></button>
    </div>}
    {environmentLabel && sshOffer && <section className="ssh-install-offer" aria-label="安装远端 zsh">
      <strong><Icon name="server"/>在 {environmentLabel} 安装 zsh？</strong>
      <p>{container ? '安装到当前容器，启用底部编辑器、命令块和 Agent。' : '安装后自动重连，启用底部编辑器、命令块和块内 AI。'}</p>
      <code>{sshOffer.command}</code>
      <div><button ref={basicButton} className="btn btn-secondary" onClick={()=>answerSetup.current?.(false)}>使用 {sshOffer.shell === 'bash' ? 'Bash' : 'sh'}</button>
        <button className="btn btn-primary" onClick={()=>answerSetup.current?.(true)}>{container ? '安装并启用' : '安装并重连'}</button></div>
    </section>}
    {(!container || !!pane.remoteDirectory) && !docked && (agentEntry || (!approvalTicket && pane.state==='running' && !sshOffer)) && <div className="terminal-agent-slot">{agentButton}</div>}
    {(pane.state === 'failed' || pane.state === 'exited') && <div className="terminal-result">
      <Notice tone={pane.state === 'failed' ? 'error' : 'info'} actions={
        !container && <button className="btn btn-secondary btn-sm" onClick={ssh && !approvalTicket ? ()=>reconnect.current?.() : restart}>{approvalTicket && ssh ? '打开 SSH 终端' : ssh ? '重新连接' : pane.state === 'failed' ? '重试' : '重新启动'}</button>
      }>{pane.message}</Notice>
    </div>}
  </section>;
}
