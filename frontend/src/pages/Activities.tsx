import { useQuery } from '@tanstack/react-query';
import { Register, RegisterField, changedFields } from '../components/Register';
import { AppShell } from '../components/ui/design';
import { QueryError } from '../components/ui/QueryError';
import { ListSkeleton } from '../components/ui/Skeleton';
import { activitiesApi } from '../services/api';
import type { Activity } from '../types';

const categoryLabels = {
  WORK: 'Arbete',
  TRAVEL: 'Resa',
  MEETING: 'Möte',
  INTERNAL: 'Internt',
  CHANGE_ORDER: 'ÄTA',
  ABSENCE: 'Frånvaro',
};

function saveActivity(form: FormData, activity?: Activity) {
  const values = {
    name: String(form.get('name')),
    code: String(form.get('code')),
    category: form.get('category') as Activity['category'],
    sortOrder: Number(form.get('sortOrder')),
  };
  if (!activity) return activitiesApi.create({ ...values, billableDefault: true });
  const changes = changedFields(activity, values);
  return changes && activitiesApi.update(activity.id, changes);
}

export default function Activities() {
  const { data: activities = [], isLoading, isError, isRefetchError, error, refetch } = useQuery({
    queryKey: ['activities'],
    queryFn: () => activitiesApi.list(),
  });
  if (isLoading) return <ListSkeleton />;
  const networkLoss = isRefetchError && error instanceof TypeError;
  if (isError && !networkLoss) return <AppShell><QueryError title="Aktivitetsregistret kunde inte hämtas" onRetry={() => void refetch()} /></AppShell>;

  const sortedActivities = [...activities].sort((a, b) => {
    if (a.category !== b.category) return a.category.localeCompare(b.category);
    return (a.sortOrder || 0) - (b.sortOrder || 0) || a.name.localeCompare(b.name);
  });
  return <Register kind="aktivitet" items={sortedActivities} save={saveActivity} remove={activitiesApi.delete}
    retryRefresh={networkLoss ? () => void refetch() : undefined}
    searchFields={activity => [activity.code, categoryLabels[activity.category]]}
    renderRow={activity => <>
      <div><strong>{activity.name}</strong><small>{activity.code} · {categoryLabels[activity.category] || activity.category}</small></div>
      <span className="text-[13px] tabular-nums text-graphite-700">Sortering {activity.sortOrder || 0}</span>
    </>}
    renderFields={activity => <>
      <div className="grid gap-3 sm:grid-cols-2 sm:gap-4">
        <RegisterField name="code" label="Kod *" defaultValue={activity?.code} placeholder="MONT" required />
        <label>
          <span className="label">Kategori</span>
          <select name="category" defaultValue={activity?.category || 'WORK'} className="input">
            {Object.entries(categoryLabels).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          </select>
        </label>
      </div>
      <RegisterField name="sortOrder" type="number" label="Sorteringsordning" defaultValue={activity?.sortOrder || 0} />
      <p className="text-sm text-graphite-600">Kod och kategori används i rapporter och löneunderlag.</p>
    </>}
  />;
}
