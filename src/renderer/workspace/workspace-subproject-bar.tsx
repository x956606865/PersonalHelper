import type { Project } from '../../contracts/organization';

/** Reusable `[全部 | 子项目]` filter chips for multi-project workspace views (WORKSPACE-R7, R9). */
export function SubprojectFilterChips({
  projects,
  primaryProjectId,
  value,
  onChange,
}: {
  projects: readonly Project[];
  primaryProjectId: string;
  value: string | null;
  onChange: (projectId: string | null) => void;
}) {
  if (projects.length <= 1) return null;
  return (
    <div className="ws-filter-chips" role="group" aria-label="按子项目筛选">
      <button
        type="button"
        className="chip"
        aria-pressed={value === null}
        onClick={() => onChange(null)}
      >
        全部（{projects.length}）
      </button>
      {projects.map((project) => (
        <button
          key={project.id}
          type="button"
          className="chip"
          aria-pressed={value === project.id}
          onClick={() => onChange(project.id)}
        >
          {project.id === primaryProjectId ? `主 · ${project.name}` : project.name}
        </button>
      ))}
    </div>
  );
}

/** Compact target subproject selector for creation actions inside multi-project groups. */
export function SubprojectTargetSelect({
  projects,
  primaryProjectId,
  value,
  label = '归属项目',
  onChange,
}: {
  projects: readonly Project[];
  primaryProjectId: string;
  value: string;
  label?: string;
  onChange: (projectId: string) => void;
}) {
  if (projects.length <= 1) return null;
  return (
    <label className="ws-target-picker">
      <span>{label}</span>
      <select
        className="select compact-select"
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        {projects.map((project) => (
          <option key={project.id} value={project.id}>
            {project.id === primaryProjectId ? `${project.name}（主项目）` : project.name}
          </option>
        ))}
      </select>
    </label>
  );
}
