import fs from 'node:fs';
import type { Dirent } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

type Obj = Record<string, unknown>;
type Missing = { storedName: string; originalName: string | null; documentId: string | null };
type RootResult = { category: string; exists: boolean; filesScanned: number; exactStoredNameMatches: number; originalFilenameMatches: number; unreadableDirectories: number; skippedArchives: number };
const projectRoot=process.cwd();
const databasePath=path.resolve(process.env.EDOCASTI_DATA_FILE||path.join(projectRoot,'data','edocasti.sqlite'));
const uploadsRoot=path.resolve(process.env.EDOCASTI_UPLOADS_DIR||path.join(projectRoot,'data','uploads'));
const admissionsRoot=path.join(uploadsRoot,'admissions');
const excluded=new Set(['node_modules','.git','.next','dist','build','coverage','data']);
function isObj(v:unknown):v is Obj{return typeof v==='object'&&v!==null&&!Array.isArray(v);}
function str(v:unknown):string|null{return typeof v==='string'&&v.trim()?v.trim():null;}
function validName(v:string):boolean{return path.basename(v)===v&&v!=='.'&&v!=='..'&&!v.includes('/')&&!v.includes('\\');}
function discoverRoots():Array<{category:string;path:string}>{
 const roots:Array<{category:string;path:string}>=[];
 const add=(category:string,p:string)=>{const full=path.resolve(p);if(full!==projectRoot&&!full.startsWith(projectRoot+path.sep))return;if(!roots.some(r=>r.path===full))roots.push({category,path:full});};
 add('backups-folder',path.join(projectRoot,'backups'));
 add('historical-backup-folder',path.join(projectRoot,'_backup'));
 add('data-backup-folder',path.join(projectRoot,'data','backups'));
 try{
  for(const entry of fs.readdirSync(projectRoot,{withFileTypes:true})){
   if(!entry.isDirectory()||entry.isSymbolicLink())continue;
   if(/^EDOCASTI-(?:backup-|.*-Update(?:-|$))/i.test(entry.name))add('named-project-backup',path.join(projectRoot,entry.name));
   if(/^PHASE[0-9]+-.*-SAFETY-BACKUP/i.test(entry.name))add('phase-safety-backup',path.join(projectRoot,entry.name));
  }
 }catch{}
 return roots;
}
function scan(root:{category:string;path:string},stored:Set<string>,original:Set<string>):RootResult{
 let filesScanned=0,exactStoredNameMatches=0,originalFilenameMatches=0,unreadableDirectories=0,skippedArchives=0;
 if(!fs.existsSync(root.path))return{category:root.category,exists:false,filesScanned,exactStoredNameMatches,originalFilenameMatches,unreadableDirectories,skippedArchives};
 let rootStat:fs.Stats;try{rootStat=fs.lstatSync(root.path);}catch{return{category:root.category,exists:false,filesScanned,exactStoredNameMatches,originalFilenameMatches,unreadableDirectories,skippedArchives};}
 if(!rootStat.isDirectory()||rootStat.isSymbolicLink())return{category:root.category,exists:false,filesScanned,exactStoredNameMatches,originalFilenameMatches,unreadableDirectories,skippedArchives};
 const pending=[root.path],visited=new Set<string>();
 while(pending.length){
  const dir=pending.pop()!;let real:string;
  try{real=fs.realpathSync(dir);}catch{unreadableDirectories++;continue;}
  if(visited.has(real))continue;visited.add(real);
  let entries:Dirent[];try{entries=fs.readdirSync(dir,{withFileTypes:true});}catch{unreadableDirectories++;continue;}
  for(const e of entries){
   if(e.isSymbolicLink())continue;
   const full=path.join(dir,e.name);
   if(e.isDirectory()){
    if(dir===projectRoot&&excluded.has(e.name))continue;
    if(root.category==='project-root-non-data' && path.resolve(full)===uploadsRoot)continue;
    pending.push(full);continue;
   }
   if(!e.isFile())continue;
   filesScanned++;
   if(/\.(?:zip|7z|rar|tar|gz|tgz)$/i.test(e.name)){skippedArchives++;continue;}
   const base=e.name.toLowerCase();
   if(stored.has(base))exactStoredNameMatches++;
   if(original.has(base))originalFilenameMatches++;
  }
 }
 return{category:root.category,exists:true,filesScanned,exactStoredNameMatches,originalFilenameMatches,unreadableDirectories,skippedArchives};
}
function scanJsonBackupFile(filePath:string,stored:Set<string>,original:Set<string>):RootResult{
 const category='state-json-backup';
 let exactStoredNameMatches=0,originalFilenameMatches=0,filesScanned=0;
 if(!fs.existsSync(filePath))return{category,exists:false,filesScanned,exactStoredNameMatches,originalFilenameMatches,unreadableDirectories:0,skippedArchives:0};
 try{
  const st=fs.lstatSync(filePath);
  if(!st.isFile()||st.isSymbolicLink())return{category,exists:false,filesScanned,exactStoredNameMatches,originalFilenameMatches,unreadableDirectories:0,skippedArchives:0};
  filesScanned=1;
  const parsed=JSON.parse(fs.readFileSync(filePath,'utf8')) as unknown;
  const seen=new Set<object>();
  const visit=(value:unknown):void=>{
   if(typeof value==='string'){
    const normalized=value.trim().replace(/\\\\/g,'/');
    const base=path.posix.basename(normalized).toLowerCase();
    if(stored.has(base))exactStoredNameMatches++;
    if(original.has(base))originalFilenameMatches++;
    return;
   }
   if(!value||typeof value!=='object'||seen.has(value as object))return;
   seen.add(value as object);
   if(Array.isArray(value)){for(const item of value)visit(item);return;}
   for(const item of Object.values(value as Record<string,unknown>))visit(item);
  };
  visit(parsed);
  return{category,exists:true,filesScanned,exactStoredNameMatches,originalFilenameMatches,unreadableDirectories:0,skippedArchives:0};
 }catch{
  return{category,exists:true,filesScanned,exactStoredNameMatches,originalFilenameMatches,unreadableDirectories:1,skippedArchives:0};
 }
}
function main():void{
 if(!fs.existsSync(databasePath))throw new Error('SQLite source file not found.');
 const db=new DatabaseSync(databasePath,{readOnly:true});
 try{
  const rows=db.prepare('SELECT state,revision FROM ecasti_application_state WHERE singleton_id=1').all() as Array<{state:string;revision:number}>;
  if(rows.length!==1)throw new Error('Expected exactly one application-state row.');
  const state=JSON.parse(rows[0].state) as Obj;
  const docs=Array.isArray(state.uploadedDocuments)?state.uploadedDocuments:[];
  const missing:Missing[]=[];
  for(const raw of docs){
   if(!isObj(raw))continue;
   const storedName=str(raw.storedName);if(!storedName||!validName(storedName))continue;
   const full=path.resolve(admissionsRoot,storedName);
   let exists=false;try{const st=fs.lstatSync(full);exists=st.isFile()&&!st.isSymbolicLink();}catch{}
   if(!exists)missing.push({storedName,originalName:str(raw.fileName),documentId:str(raw.id)});
  }
  const stored=new Set(missing.map(x=>x.storedName.toLowerCase()));
  const original=new Set(missing.map(x=>x.originalName?.toLowerCase()).filter((x):x is string=>Boolean(x)));
  const roots=discoverRoots().map(root=>scan(root,stored,original));
  const stateBackupFiles=fs.readdirSync(projectRoot,{withFileTypes:true})
   .filter(e=>e.isFile()&&!e.isSymbolicLink()&&/^backup-ecasti-state-.*\\.json$/i.test(e.name))
   .map(e=>scanJsonBackupFile(path.join(projectRoot,e.name),stored,original));
  roots.push(...stateBackupFiles);
  const exactTotals=roots.reduce((n,r)=>n+r.exactStoredNameMatches,0);
  const originalTotals=roots.reduce((n,r)=>n+r.originalFilenameMatches,0);
  const archiveTotals=roots.reduce((n,r)=>n+r.skippedArchives,0);
  console.log(JSON.stringify({
   status:'PASS',
   source:path.basename(databasePath),
   revision:Number(rows[0].revision),
   missingDocumentRecords:missing.length,
   distinctMissingStoredNames:stored.size,
   distinctOriginalFilenames:original.size,
   backupSearchRoots:roots,
   summary:{
    exactStoredNameMatchesOutsideAdmissions:exactTotals,
    originalFilenameMatchesOutsideAdmissions:originalTotals,
    archiveFilesSkippedWithoutExtraction:archiveTotals,
    unreadableDirectories:roots.reduce((n,r)=>n+r.unreadableDirectories,0),
    candidateRecoveryFound:exactTotals>0||originalTotals>0
   },
   limitations:'Filename matches are leads, not proof of identity. Archive contents and cloud-synced/remote backups are not inspected. Original filenames may collide.',
   privacy:'Only search-root categories and aggregate counts are emitted; no record IDs, filenames, paths, URLs, hashes, or file contents.',
   sideEffects:{sqliteOpenedReadOnly:true,sqliteWritesPerformed:false,filesReadForContent:false,filesWritten:false,filesDeleted:false,neonConnectionOpened:false,cloudinaryConnectionOpened:false}
  },null,2));
 }finally{db.close();}
}
main();
