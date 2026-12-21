import React, { useEffect, useState } from 'react';
import { api, type SystemFeeDesignation } from '../services/api';

export function SystemFeeDesignationManager() {
  const [items,setItems]=useState<SystemFeeDesignation[]>([]);
  const [code,setCode]=useState('');
  const [label,setLabel]=useState('');
  const [editing,setEditing]=useState<string|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  async function reload() { const r=await api.getSystemFeeDesignations(true); setItems(r.items); }
  useEffect(()=>{ let live=true; api.getSystemFeeDesignations(true).then(r=>{if(live)setItems(r.items);}).catch((e:any)=>{if(live)setError(e.message||'Unable to load designations.');}); return ()=>{live=false;}; },[]);
  async function run(work:()=>Promise<unknown>) {
    setBusy(true);setError('');setMessage('');
    try { await work(); await reload(); setMessage('Designation saved.'); setEditing(null);setCode('');setLabel(''); }
    catch(e:any){setError(e.message||'Unable to save designation.');} finally{setBusy(false);}
  }
  return <section className="space-y-4">
    <h3 className="font-bold">System Fee Designations</h3>
    <p className="text-sm">Manage document fee codes. Built-in workflow codes are protected; codes already in use cannot be deactivated.</p>
    {error && <p role="alert" className="text-red-600">{error}</p>}
    {message && <p role="status">{message}</p>}
    <form className="flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault();void run(()=>editing?api.updateSystemFeeDesignation(editing,{label}):api.createSystemFeeDesignation({code,label}));}}>
      <input aria-label="Designation code" placeholder="SYSTEM_CODE" required maxLength={64} disabled={busy||!!editing} value={code} onChange={e=>setCode(e.target.value.toUpperCase())} className="border rounded p-2" />
      <input aria-label="Designation label" placeholder="Designation label" required maxLength={150} disabled={busy} value={label} onChange={e=>setLabel(e.target.value)} className="border rounded p-2" />
      <button disabled={busy} className="border rounded px-3">{editing?'Save':'Create'}</button>
      {editing && <button type="button" onClick={()=>{setEditing(null);setCode('');setLabel('');}}>Cancel</button>}
    </form>
    <div className="space-y-2">{items.map(d=><div key={d.code} className="border rounded p-3 flex flex-wrap gap-3 items-center">
      <div className="flex-1"><strong>{d.code}</strong> — {d.label}<div className="text-xs">{d.scope} · {d.isActive?'Active':'Inactive'}{d.isProtected?' · Protected':''}</div></div>
      {!d.isProtected && <><button disabled={busy} onClick={()=>{setEditing(d.code);setCode(d.code);setLabel(d.label);}}>Edit</button>
      <button disabled={busy} onClick={()=>void run(()=>api.updateSystemFeeDesignation(d.code,{isActive:!d.isActive}))}>{d.isActive?'Deactivate':'Activate'}</button></>}
    </div>)}</div>
  </section>;
}
