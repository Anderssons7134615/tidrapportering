import { useQuery } from '@tanstack/react-query';
import { Register, RegisterField, changedFields } from '../components/Register';
import { AppShell } from '../components/ui/design';
import { QueryError } from '../components/ui/QueryError';
import { ListSkeleton } from '../components/ui/Skeleton';
import { usersApi } from '../services/api';
import type { User } from '../types';
import { roleLabel } from '../utils/navigation';

function saveUser(form: FormData, user?: User) {
  const values = {
    name: String(form.get('name')),
    email: String(form.get('email')),
    role: form.get('role') as User['role'],
  };
  if (!user) return usersApi.create({ ...values, password: String(form.get('password')) });
  const allowIncompleteWeekApproval = form.has('allowIncompleteWeekApproval');
  const changes = changedFields(user, {
    ...values,
    ...(allowIncompleteWeekApproval !== Boolean(user.allowIncompleteWeekApproval) ? { allowIncompleteWeekApproval } : {}),
  });
  return changes && usersApi.update(user.id, changes);
}

export default function UsersPage() {
  const { data: users = [], isLoading, isError, isRefetchError, error, refetch } = useQuery({
    queryKey: ['users'],
    queryFn: usersApi.list,
  });
  if (isLoading) return <ListSkeleton />;
  const networkLoss = isRefetchError && error instanceof TypeError;
  if (isError && !networkLoss) return <AppShell><QueryError title="Användarregistret kunde inte hämtas" onRetry={() => void refetch()} /></AppShell>;

  return <Register kind="användare" items={users} save={saveUser} remove={usersApi.delete}
    retryRefresh={networkLoss ? () => void refetch() : undefined}
    searchFields={user => [user.email, roleLabel[user.role]]}
    renderRow={user => <>
      <div><strong>{user.name}</strong><small>{user.email}</small></div>
      <span className="text-[13px] text-graphite-700">{roleLabel[user.role]}</span>
    </>}
    renderFields={user => <>
      <RegisterField name="email" type="email" label="E-post *" defaultValue={user?.email} required />
      {!user && <RegisterField name="password" type="password" label="Lösenord *" required minLength={6} autoComplete="new-password" placeholder="Minst 6 tecken" />}
      <label>
        <span className="label">Roll</span>
        <select name="role" defaultValue={user?.role || 'EMPLOYEE'} className="input">
          <option value="EMPLOYEE">Medarbetare</option>
          <option value="ACCOUNTANT">Lön och ekonomi</option>
          <option value="SUPERVISOR">Arbetsledare</option>
          <option value="ADMIN">Administratör</option>
        </select>
      </label>
      {user && <label className="flex min-h-11 cursor-pointer items-start gap-3 border-t border-graphite-200 pt-3">
        <input type="checkbox" name="allowIncompleteWeekApproval" defaultChecked={user.allowIncompleteWeekApproval ?? false}
          className="mt-1 h-5 w-5 shrink-0 rounded border-graphite-300 text-primary-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-600" />
        <span><span className="block text-sm font-medium">Tillåt attest av ofullständiga veckor</span>
          <span className="mt-1 block text-sm text-graphite-600">Personens rapporterade tid kan attesteras även om tid saknas på någon vardag. Övriga attestregler gäller.</span></span>
      </label>}
    </>}
  />;
}
