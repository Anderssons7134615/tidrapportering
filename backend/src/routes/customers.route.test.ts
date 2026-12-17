import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { createCustomerRoutes } from './customers.js';

const users = {
  ADMIN: { id: 'admin-1', email: 'admin@test', role: 'ADMIN', companyId: 'company-a', sessionVersion: 0 },
  ACCOUNTANT: { id: 'accountant-1', email: 'accountant@test', role: 'ACCOUNTANT', companyId: 'company-a', sessionVersion: 0 },
} as const;

async function appWith(db: any) {
  const app = Fastify();
  app.decorate('authenticate', async (request: any) => {
    request.user = users[String(request.headers['x-test-role'] || 'ADMIN') as keyof typeof users];
  });
  await app.register(createCustomerRoutes(db), { prefix: '/api/customers' });
  return app;
}

test('accountant cannot access customer register or raw project details', async () => {
  let findUniqueCalled = false;
  const app = await appWith({ customer: { findMany: async () => [], findUnique: async () => { findUniqueCalled = true; return null; } } });
  for (const url of ['/api/customers', '/api/customers/customer-1']) {
    const response = await app.inject({ method: 'GET', url, headers: { 'x-test-role': 'ACCOUNTANT' } });
    assert.equal(response.statusCode, 403);
  }
  assert.equal(findUniqueCalled, false);
  await app.close();
});

test('admin can still read a customer with projects', async () => {
  const app = await appWith({ customer: { findUnique: async () => ({ id: 'customer-1', companyId: 'company-a', name: 'Kund', projects: [] }) } });
  const response = await app.inject({ method: 'GET', url: '/api/customers/customer-1', headers: { 'x-test-role': 'ADMIN' } });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().name, 'Kund');
  await app.close();
});

test('only active planned or ongoing projects in this company prevent customer deactivation', async t => {
  const customer = { id: 'customer-1', companyId: 'company-a', name: 'Kund', active: true };
  const projects = [
    { ...customer, status: 'PLANNED', active: false },
    { ...customer, status: 'ONGOING', active: false },
    { ...customer, status: 'COMPLETED' },
    { ...customer, status: 'ONGOING', companyId: 'company-b' },
    { ...customer, status: 'PLANNED' },
  ];
  let updates = 0, audits = 0, queries = 0;
  const app = await appWith({
    customer: {
      findUnique: async ({ where }: any) => where.id === customer.id ? customer : { ...customer, companyId: 'other' },
      update: async (args: unknown) => {
        assert.deepEqual(args, { where: { id: customer.id }, data: { active: false } });
        updates++;
      },
    },
    project: { count: async ({ where }: any) => {
      queries++;
      return projects.filter(row => row.id === where.customerId &&
        (!where.companyId || row.companyId === where.companyId) &&
        (where.active == null || row.active === where.active) && where.status.in.includes(row.status)).length;
    } },
    auditLog: { create: async () => { audits++; } },
  });
  t.after(() => app.close());
  const deactivate = (id = customer.id, role = 'ADMIN') => app.inject({ method: 'DELETE', url: '/api/customers/' + id, headers: { 'x-test-role': role } });
  assert.equal((await deactivate(customer.id, 'ACCOUNTANT')).statusCode, 403);
  assert.equal((await deactivate('foreign')).statusCode, 404);
  assert.equal(queries, 0);
  assert.equal((await deactivate()).statusCode, 400);
  projects[4].status = 'ONGOING';
  assert.equal((await deactivate()).statusCode, 400);
  assert.equal(updates, 0);
  assert.equal(audits, 0);
  projects[4].active = false;
  assert.equal((await deactivate()).statusCode, 200);
  assert.equal(updates, 1);
  assert.equal(audits, 1);
});
