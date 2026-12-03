import type { AiClient } from './ai';
import type { TerminalClient } from './terminal';
import type { ShelfDragMode } from './shelf';
import type { NavigationClient } from './navigation';
import type { LanWebClient } from './lan-web';
import type { SharedClipboardClient } from './shared-clipboard';
import type { PinboardClient } from './pinboard';
import type { TodayOrderingClient } from './today-ordering';
import type { EnvClient } from './env';
import type { ServicesClient } from './services';
import type { ReleasesClient } from './releases';
import type { GitClient } from './git';
import type { ProjectContentClient } from './project-content';
import type { MilestonesClient } from './milestones';
import type { CalendarEventsClient } from './calendar-events';
import type { ScheduleClient } from './schedule';
import type { HolidaysClient } from './holidays';
import type { DiagnosticsClient } from './diagnostics';
import type { TaskNotesClient } from './task-notes';
import type { DockClient, WindowKind } from './dock';
import type { DashboardClient } from './dashboard';
import type { DockerClient } from './docker';
import type { LocalToolsClient } from './local-tools';
import type { DidaImportClient } from './dida-import';
import type { EnvAppliedClient } from './env-applied';
import type { TasksClient } from './tasks';
import type { Result } from './result';
import type { TaskCoreInfo } from './task-wire';
import type { TaskSmokeClient } from './task-smoke';
import type { ProjectDirectoryClient, ProjectsClient, TaskListsClient } from './organization';

export interface PortableUpdateClient {
  version(): Promise<string | null>;
  chooseFile(): Promise<Result<null>>;
}

export interface DragShelfClient {
  getEnabled(): Promise<Result<boolean>>;
  setEnabled(enabled: boolean): Promise<Result<boolean>>;
  onEnabledChanged(listener: () => void): () => void;
  save(file: File): Promise<void>;
  drag(id: number, mode?: ShelfDragMode): Promise<void>;
  source(file: File): Promise<number | null>;
  collectImage(url: string): Promise<void>;
}

export type ReiPanelBridge =
  | { mode: 'storage-spike'; diagnostics: DiagnosticsClient }
  | { mode: 'tasks'; ai: AiClient; projectAgent?:import('./project-agent').ProjectAgentClient; terminal?: TerminalClient; rss?:import('./rss').RssClient; tables?:import('./tables').TablesClient; projectGroups?:import('./project-groups').ProjectGroupsClient; http?:import('./http-client').HttpClient; httpForProject?:(id:string)=>import('./http-client').HttpClient; database?:import('./database').DatabaseClient; shelf?: DragShelfClient; portableUpdate: PortableUpdateClient; navigation: NavigationClient; lanWeb: LanWebClient; sharedClipboard: SharedClipboardClient; pinboard: PinboardClient; git: GitClient; releases: ReleasesClient; services: ServicesClient; env: EnvClient; envApplied: EnvAppliedClient; todayOrdering: TodayOrderingClient; holidays: HolidaysClient; schedule: ScheduleClient; calendarEvents: CalendarEventsClient; projectContent: ProjectContentClient; milestones: MilestonesClient; tasks: TasksClient; taskNotes: TaskNotesClient; projects: ProjectsClient; projectDirectory: ProjectDirectoryClient; taskLists: TaskListsClient; dock: DockClient; dashboard: DashboardClient; docker: DockerClient; localTools: LocalToolsClient; didaImport: DidaImportClient; windowKind: WindowKind;
      core: { info(): Promise<Result<TaskCoreInfo>> }; testing?: TaskSmokeClient };
declare global { interface Window { reiPanel: ReiPanelBridge } }
