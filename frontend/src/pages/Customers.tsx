import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Register, RegisterField, changedFields } from '../components/Register';
import { AppShell } from '../components/ui/design';
import { QueryError } from '../components/ui/QueryError';
import { ListSkeleton } from '../components/ui/Skeleton';
import { customersApi } from '../services/api';
import type { Customer } from '../types';

function saveCustomer(form: FormData, customer?: Customer) {
  const optional = (key: string) => String(form.get(key) || '') || null;
  const values = {
    name: String(form.get('name')),
    orgNumber: optional('orgNumber'),
    address: optional('address'),
    contactPerson: optional('contactPerson'),
    email: optional('email'),
    phone: optional('phone'),
  };
  if (!customer) return customersApi.create(values);
  const changes = changedFields(customer, values);
  return changes && customersApi.update(customer.id, changes);
}

export default function Customers() {
  const { data: customers = [], isLoading, isError, isRefetchError, error, refetch } = useQuery({
    queryKey: ['customers'],
    queryFn: () => customersApi.list(),
  });
  if (isLoading) return <ListSkeleton />;
  const networkLoss = isRefetchError && error instanceof TypeError;
  if (isError && !networkLoss) return <AppShell><QueryError title="Kundregistret kunde inte hämtas" onRetry={() => void refetch()} /></AppShell>;

  const activeCount = customers.filter(customer => customer.active).length;
  const projectCount = customers.reduce((sum, customer) => sum + (customer._count?.projects || 0), 0);
  return <Register kind="kund" items={customers} save={saveCustomer} remove={customersApi.delete}
    retryRefresh={networkLoss ? () => void refetch() : undefined}
    summary={`${activeCount} aktiva · ${projectCount} projekt totalt`}
    searchFields={customer => [customer.contactPerson, customer.email, customer.phone, customer.orgNumber, customer.address]}
    renderRow={customer => <>
      <Link to={`/projects?customerId=${encodeURIComponent(customer.id)}`} className="flex min-h-11 flex-col justify-center hover:text-primary-700">
        <strong>{customer.name} <ArrowUpRight size={14} className="inline text-graphite-500" aria-hidden="true" /></strong>
        <small>{customer._count?.projects || 0} projekt{customer.orgNumber && ` · ${customer.orgNumber}`}</small>
      </Link>
      <div className="text-[13px] text-graphite-700">
        {customer.contactPerson}
        <div className="register-contact">
          {customer.email && <small>{customer.email}</small>}
          {customer.phone && <small>{customer.phone}</small>}
        </div>
      </div>
    </>}
    renderFields={customer => <>
      <RegisterField name="orgNumber" label="Organisationsnummer" defaultValue={customer?.orgNumber || ''} placeholder="556xxx-xxxx" />
      <RegisterField name="address" label="Adress" defaultValue={customer?.address || ''} />
      <RegisterField name="contactPerson" label="Kontaktperson" defaultValue={customer?.contactPerson || ''} />
      <div className="grid gap-3 sm:grid-cols-2 sm:gap-4">
        <RegisterField name="email" type="email" label="E-post" defaultValue={customer?.email || ''} />
        <RegisterField name="phone" type="tel" label="Telefon" defaultValue={customer?.phone || ''} />
      </div>
    </>}
  />;
}
