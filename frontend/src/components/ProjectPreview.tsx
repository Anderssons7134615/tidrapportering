import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { CheckSquare, Eye, MessageSquareText } from 'lucide-react';
import type { WorkspaceProject } from '../types/projectWorkspace';
import { formatDate, formatHours, formatProjectStatus } from '../utils/format';

type Props = { projects: WorkspaceProject[]; archived: boolean };
export type PreviewControls = {
  show: (id: string, delay?: number) => void;
  cancelPending: () => void;
  clear: () => void;
};

function ProjectOverview({ projects, archived }: Props) {
  const count = projects.length;
  const groups = archived ? [{ label: 'Arkiverade', color: '#728299', size: count }] : [
    { label: 'Pågående', color: '#3562cf', size: projects.filter(p => p.status === 'ONGOING').length },
    { label: 'Planerade', color: '#eda83a', size: projects.filter(p => p.status === 'PLANNED').length },
    { label: 'Avslutade', color: '#13947e', size: projects.filter(p => p.status === 'COMPLETED').length },
  ];
  let offset = 0;
  return <div className="project-preview">
    <h2 className="section-title">Projekt i urvalet</h2>
    <div className="project-distribution">
      <div className="project-ring">
        <svg viewBox="0 0 120 120" aria-hidden="true">
          {groups.map(({ label, color, size }) => {
            if (!size) return null;
            const start = offset;
            const share = size / count * 100;
            const gap = size === count ? 0 : Math.min(1, share / 4);
            offset += share;
            return <circle key={label} cx="60" cy="60" r="52" pathLength="100" fill="none" stroke={color} strokeWidth="13"
              strokeDasharray={`${share - gap} 100`} strokeDashoffset={-start} transform="rotate(-90 60 60)" />;
          })}
        </svg>
        <span><strong>{count}</strong>projekt</span>
      </div>
      <dl className="min-w-0 flex-1">
        {groups.map(group => <div key={group.label}>
          <dt><span style={{ backgroundColor: group.color }} />{group.label}</dt>
          <dd>{group.size}</dd>
        </div>)}
      </dl>
    </div>
  </div>;
}

function ProjectGlance({ project }: { project: WorkspaceProject }) {
  const { approved, reported } = project.hours;
  const task = project.active && project.tasks.find(item => item.status !== 'DONE' && !item.archivedAt);
  const latest = project.updates[0];
  return <article className="project-preview project-glance" aria-label="Förhandsvisning">
    <div className="flex items-center justify-between gap-2 text-xs font-medium text-graphite-600">
      <span className="inline-flex items-center gap-2"><Eye size={16} aria-hidden="true" />Förhandsvisning</span>
      <span>{formatProjectStatus(project)}</span>
    </div>
    <div>
      <h2 className="text-xl font-semibold tracking-tight text-graphite-950">{project.name}</h2>
      <p className="mt-1 text-sm text-graphite-600">{project.code} · {project.customer?.name || 'Intern'}</p>
    </div>
    {(reported !== null || approved !== null) && <div>
      <div className="workspace-hours">
        {reported !== null && <div><strong>{formatHours(reported)}</strong><span>Rapporterat</span></div>}
        {approved !== null && <div><strong>{formatHours(approved)}</strong><span>Attesterat</span></div>}
      </div>
      {reported !== null && reported > 0 && approved !== null && <div className="preview-hours-track" aria-hidden="true">
        <div style={{ width: `${Math.min(100, Math.max(0, approved / reported * 100))}%` }} />
      </div>}
    </div>}
    {task && <div>
      <h3><CheckSquare aria-hidden="true" size={16} />Nästa uppgift · {formatDate(task.dueDate)}</h3>
      <p className="line-clamp-2">{task.title}</p>
    </div>}
    {(latest || project.notes) && <div>
      <h3><MessageSquareText aria-hidden="true" size={16} />{latest ? `Senaste anteckning · ${formatDate(latest.occurredAt)}` : 'Projektanteckning'}</h3>
      <p className="line-clamp-3">{latest?.content || project.notes}</p>
    </div>}
  </article>;
}

// Keep pointer updates local to the panel, even with hundreds of project links.
export const ProjectPreview = forwardRef<PreviewControls, Props>(function ProjectPreview({ projects, archived }, ref) {
  const [id, setId] = useState<string | null>(null);
  const timer = useRef<number>();
  const cancelPending = useCallback(() => window.clearTimeout(timer.current), []);
  const clear = useCallback(() => { cancelPending(); setId(null); }, [cancelPending]);
  useImperativeHandle(ref, () => ({
    clear, cancelPending,
    show(projectId, delay = 0) {
      cancelPending();
      if (!window.matchMedia('(min-width: 1280px)').matches) return;
      if (delay) timer.current = window.setTimeout(() => setId(projectId), delay);
      else setId(projectId);
    },
  }), [clear, cancelPending]);
  useEffect(() => {
    const screen = window.matchMedia('(min-width: 1280px)');
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') clear(); };
    window.addEventListener('keydown', onKey);
    screen.addEventListener('change', clear);
    return () => {
      cancelPending();
      window.removeEventListener('keydown', onKey);
      screen.removeEventListener('change', clear);
    };
  }, [clear, cancelPending]);

  const project = projects.find(item => item.id === id);
  return project ? <ProjectGlance key={project.id} project={project} /> : <ProjectOverview projects={projects} archived={archived} />;
});
