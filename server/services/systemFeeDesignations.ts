import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { getConnection, tx, audit } from './mysqlFeeRepository';
import { db } from '../db';

type Row = Record<string, any>;
function fail(message: string, statusCode = 400): never {
  throw Object.assign(new Error(message), { statusCode });
}
function codeOf(value: unknown): string {
  if (typeof value !== 'string') return fail('Designation code must be text.');
  const code = value.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(code)) return fail('Use 1–64 uppercase letters, numbers or underscores, starting with a letter.');
  return code;
}
function labelOf(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 150) return fail('A label of up to 150 characters is required.');
  return value.trim();
}
function map(r: Row) {
  return { code: String(r.code), label: String(r.label), scope: String(r.scope),
    isProtected: Boolean(Number(r.is_protected)), isActive: Boolean(Number(r.is_active)),
    createdAt: r.created_at, updatedAt: r.updated_at };
}
export type SystemFeeDesignation = ReturnType<typeof map>;
function sqlite<T>(fn: (d: DatabaseSync) => T): T { return db.withSqliteDatabase(fn); }
function transaction<T>(d: DatabaseSync, fn: () => T): T {
  d.exec('BEGIN IMMEDIATE');
  try { const result = fn(); d.exec('COMMIT'); return result; }
  catch (e) { d.exec('ROLLBACK'); throw e; }
}
function sqliteAudit(d: DatabaseSync, actor: string, action: string, code: string, details: Row, ip: string | null) {
  if (!actor.trim()) fail('Audit actor required.');
  d.prepare('INSERT INTO fee_audit_logs (id,actor_user_id,action,resource_type,resource_id,details,ip_address,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(crypto.randomUUID(),actor,action,'SYSTEM_FEE_DESIGNATION',code,JSON.stringify(details),ip,new Date().toISOString());
}
export async function listSystemFeeDesignations(includeInactive = false) {
  if (db.getDatabaseAdapter() === 'sqlite') return sqlite(d => (d.prepare('SELECT * FROM system_fee_designations WHERE (? = 1 OR is_active = 1) ORDER BY scope,code').all(includeInactive ? 1 : 0) as Row[]).map(map));
  if (db.getDatabaseAdapter() !== 'mysql') return fail('Designation registry requires SQLite or MariaDB.',503);
  const c=await getConnection();
  try { const [rows]=await c.execute('SELECT * FROM system_fee_designations WHERE (? = TRUE OR is_active = TRUE) ORDER BY scope,code',[includeInactive]); return (rows as Row[]).map(map); }
  finally { c.release(); }
}
export async function saveSystemFeeDesignation(actor: string, input: Row, existingCode: string | null, ip: string | null) {
  const code=codeOf(existingCode ?? input.code);
  if (existingCode && input.code !== undefined && codeOf(input.code)!==code) fail('Designation codes cannot be changed.');
  const label=input.label === undefined ? undefined : labelOf(input.label);
  if (!existingCode && !label) fail('A designation label is required.');
  if (input.isActive !== undefined && typeof input.isActive !== 'boolean') fail('Active status must be boolean.');
  if (!existingCode && input.isActive === false) fail('New designations must be active.');
  const changes=(old: Row | undefined, used: boolean) => {
    if (!existingCode && old) fail('This designation code already exists.',409);
    if (existingCode && !old) fail('Designation not found.',404);
    if (old && Boolean(Number(old.is_protected))) fail('Built-in designations cannot be changed.',409);
    if (old && input.isActive === false && used) fail('A designation in use cannot be deactivated.',409);
    return {label: label ?? old?.label, active: input.isActive ?? (old ? Boolean(Number(old.is_active)) : true)};
  };
  if (db.getDatabaseAdapter()==='sqlite') return sqlite(d => transaction(d,()=>{
    const old=d.prepare('SELECT * FROM system_fee_designations WHERE code=?').get(code) as Row|undefined;
    const used=!!d.prepare('SELECT 1 FROM fee_catalog WHERE fee_code=? LIMIT 1').get(code);
    const v=changes(old,used), now=new Date().toISOString();
    if (old) d.prepare('UPDATE system_fee_designations SET label=?,is_active=?,updated_at=? WHERE code=?').run(v.label,v.active?1:0,now,code);
    else d.prepare("INSERT INTO system_fee_designations (code,label,scope,is_protected,is_active,created_at,updated_at) VALUES (?,?,'DOCUMENT',0,1,?,?)").run(code,v.label,now,now);
    sqliteAudit(d,actor,old?'SYSTEM_FEE_DESIGNATION_UPDATED':'SYSTEM_FEE_DESIGNATION_CREATED',code,{before:old?map(old):null,label:v.label,isActive:v.active},ip);
    return map(d.prepare('SELECT * FROM system_fee_designations WHERE code=?').get(code) as Row);
  }));
  if (db.getDatabaseAdapter()!=='mysql') return fail('Designation registry requires SQLite or MariaDB.',503);
  return tx(async c=>{
    const [rows]=await c.execute('SELECT * FROM system_fee_designations WHERE code=? FOR UPDATE',[code]);
    const old=(rows as Row[])[0];
    const [refs]=await c.execute('SELECT id FROM fee_catalog WHERE fee_code=? LIMIT 1 FOR UPDATE',[code]);
    const v=changes(old,(refs as Row[]).length>0);
    try {
      if(old) await c.execute('UPDATE system_fee_designations SET label=?,is_active=?,updated_at=CURRENT_TIMESTAMP(3) WHERE code=?',[v.label,v.active,code]);
      else await c.execute("INSERT INTO system_fee_designations (code,label,scope,is_protected,is_active) VALUES (?,?,'DOCUMENT',FALSE,TRUE)",[code,v.label]);
    } catch(e:any) { if(e?.code==='ER_DUP_ENTRY') fail('This designation code already exists.',409); throw e; }
    await audit(c,actor,old?'SYSTEM_FEE_DESIGNATION_UPDATED':'SYSTEM_FEE_DESIGNATION_CREATED',code,{before:old?map(old):null,label:v.label,isActive:v.active},ip,'SYSTEM_FEE_DESIGNATION');
    const [out]=await c.execute('SELECT * FROM system_fee_designations WHERE code=?',[code]);
    return map((out as Row[])[0]);
  });
}
// Called inside the same transaction as catalog assignment, locking the registry row in MariaDB.
export function requireSqliteDesignation(d: DatabaseSync, code: string) {
  const row=d.prepare('SELECT is_active FROM system_fee_designations WHERE code=?').get(code) as Row|undefined;
  if(!row || !row.is_active) fail('Designation is missing or inactive.',409);
}
export async function requireMysqlDesignation(c: import('mysql2/promise').PoolConnection, code: string) {
  const [rows]=await c.execute('SELECT is_active FROM system_fee_designations WHERE code=? FOR UPDATE',[code]);
  if(!(rows as Row[])[0]?.is_active) fail('Designation is missing or inactive.',409);
}
