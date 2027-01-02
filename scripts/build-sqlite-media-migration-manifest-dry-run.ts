import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

type Obj = Record<string, unknown>;
type MediaReference = { fieldPath: string; declaredMime: string; sha256: string; byteLength: number; detectedMime: string; validation: string };
type LocalDocument = {
  documentId: string | null;
  storedName: string;
  originalFileName: string | null;
  relativePath: string;
  exists: boolean;
  byteLength: number | null;
  sha256: string | null;
  declaredMime: string | null;
  detectedMime: string | null;
  mimeValidation: string;
  applicationReferenceCount: number;
  studentReferenceCount: number;
  auditLogReferenceCount: number;
};
const databasePath = path.resolve(process.env.EDOCASTI_DATA_FILE || path.join(process.cwd(), 'data', 'edocasti.sqlite'));
const uploadsRoot = path.resolve(process.env.EDOCASTI_UPLOADS_ROOT || path.join(process.cwd(), 'data', 'uploads'));
const admissionsRoot = path.resolve(uploadsRoot, 'admissions');
const outputPath = path.resolve(process.env.EDOCASTI_MEDIA_MANIFEST_OUTPUT || path.join(process.cwd(), 'data', 'media-migration-manifest.private.json'));

function isObj(v: unknown): v is Obj { return typeof v === 'object' && v !== null && !Array.isArray(v); }
function text(v: unknown): string { return typeof v === 'string' ? v.trim() : ''; }
function decodeDataUrl(value: string): { mime: string; bytes: Buffer } | null {
  const m = /^data:([^;,]+)?((?:;[^,]*)?),(.*)$/is.exec(value);
  if (!m) return null;
  try {
    const mime = (m[1] || 'text/plain').toLowerCase();
    const meta = m[2] || '';
    const payload = m[3] || '';
    if (/;base64/i.test(meta)) {
      const compact = payload.replace(/\s/g, '');
      if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(compact)) return null;
      const bytes = Buffer.from(compact, 'base64');
      if (bytes.toString('base64') !== compact || !bytes.length) return null;
      return { mime, bytes };
    }
    const bytes = Buffer.from(decodeURIComponent(payload), 'utf8');
    return bytes.length ? { mime, bytes } : null;
  } catch { return null; }
}
function detectMime(b: Buffer): string {
  if (b.length >= 8 && b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png';
  if (b.length >= 3 && b[0]===255 && b[1]===216 && b[2]===255) return 'image/jpeg';
  if (b.length >= 6 && ['GIF87a','GIF89a'].includes(b.subarray(0,6).toString('ascii'))) return 'image/gif';
  if (b.length >= 12 && b.subarray(0,4).toString('ascii')==='RIFF' && b.subarray(8,12).toString('ascii')==='WEBP') return 'image/webp';
  if (b.length >= 5 && b.subarray(0,5).toString('ascii')==='%PDF-') return 'application/pdf';
  const head=b.subarray(0,512).toString('utf8').replace(/^\uFEFF/,'').trimStart();
  if (/^(?:<\?xml[^>]*>\s*)?<svg[\s>]/i.test(head)) return 'image/svg+xml';
  return 'application/octet-stream';
}
function sha(b: Buffer): string { return crypto.createHash('sha256').update(b).digest('hex'); }
function safeFile(name: string): string | null {
  if (!name || path.basename(name)!==name || name.includes('/') || name.includes('\\')) return null;
  const full=path.resolve(admissionsRoot,name);
  if (path.dirname(full)!==admissionsRoot) return null;
  try { const st=fs.lstatSync(full); return st.isFile() && !st.isSymbolicLink() ? full : null; } catch { return null; }
}
function mimeValidation(declared: string | null, detected: string): string {
  if (!declared) return 'DECLARED_MIME_MISSING';
  const d=declared.toLowerCase().split(';')[0].trim();
  if (d===detected) return 'MATCH';
  if (d==='image/jpg' && detected==='image/jpeg') return 'MATCH_ALIAS';
  return 'MISMATCH_REVIEW';
}
function main(): void {
  if (!fs.existsSync(databasePath)) throw new Error('SQLite source file not found.');
  const db=new DatabaseSync(databasePath,{readOnly:true});
  try {
    const rows=db.prepare('SELECT state, revision FROM ecasti_application_state WHERE singleton_id = 1').all() as Array<{state:string;revision:number}>;
    if(rows.length!==1) throw new Error('Expected exactly one application-state row.');
    const state:unknown=JSON.parse(rows[0].state);
    if(!isObj(state)) throw new Error('Application-state root is invalid.');

    const dataAssets=new Map<string,{sha256:string;byteLength:number;detectedMime:string;references:MediaReference[]}>();
    const dataUrlErrors:Array<{fieldPath:string;reason:string}>=[];
    function walkData(value:unknown, fieldPath:string):void {
      if(typeof value==='string' && /^data:/i.test(value.trim())) {
        const decoded=decodeDataUrl(value.trim());
        if(!decoded){dataUrlErrors.push({fieldPath,reason:'INVALID_DATA_URL'});return;}
        const digest=sha(decoded.bytes), detected=detectMime(decoded.bytes);
        const validation=mimeValidation(decoded.mime,detected);
        const ref:MediaReference={fieldPath,declaredMime:decoded.mime,sha256:digest,byteLength:decoded.bytes.length,detectedMime:detected,validation};
        const existing=dataAssets.get(digest);
        if(existing) existing.references.push(ref);
        else dataAssets.set(digest,{sha256:digest,byteLength:decoded.bytes.length,detectedMime:detected,references:[ref]});
        return;
      }
      if(Array.isArray(value)){value.forEach((v,i)=>walkData(v,fieldPath+'['+i+']'));return;}
      if(isObj(value)) for(const [k,v] of Object.entries(value)) walkData(v,fieldPath?fieldPath+'.'+k:k);
    }
    walkData(state,'');

    const docs=Array.isArray(state.uploadedDocuments)?state.uploadedDocuments.filter(isObj):[];
    const docsById=new Map<string,Obj>();
    const docsByFilename=new Map<string,Obj[]>();
    for(const d of docs){
      const id=text(d.id), name=text(d.fileName);
      if(id) docsById.set(id,d);
      if(name){const key=name.toLowerCase();docsByFilename.set(key,[...(docsByFilename.get(key)||[]),d]);}
    }
    const refs=new Map<string,{application:number;student:number;audit:number}>();
    const addRef=(doc:Obj|undefined,kind:'application'|'student'|'audit')=>{
      if(!doc)return;
      const id=text(doc.id);
      let target=id?docsById.get(id):undefined;
      if(!target){
        const name=text(doc.fileName);
        const matches=name?docsByFilename.get(name.toLowerCase())||[]:[];
        if(matches.length===1) target=matches[0];
      }
      if(!target)return;
      const targetId=text(target.id); if(!targetId)return;
      const counts=refs.get(targetId)||{application:0,student:0,audit:0};
      counts[kind]++; refs.set(targetId,counts);
    };
    for(const app of (Array.isArray(state.applications)?state.applications:[])){
      if(isObj(app)&&Array.isArray(app.uploadedDocuments)) for(const d of app.uploadedDocuments) if(isObj(d)) addRef(d,'application');
    }
    for(const student of (Array.isArray(state.students)?state.students:[])){
      if(isObj(student)&&Array.isArray(student.postAdmissionDocuments)) for(const d of student.postAdmissionDocuments) if(isObj(d)) addRef(d,'student');
    }
    for(const log of (Array.isArray(state.auditLogs)?state.auditLogs:[])){
      if(isObj(log)&&isObj(log.details)) addRef(log.details,'audit');
    }

    const localDocuments:LocalDocument[]=[];
    for(const d of docs){
      const storedName=text(d.storedName);
      const full=safeFile(storedName);
      const docId=text(d.id)||null;
      const declared=text(d.mimeType)||null;
      const counts=docId?refs.get(docId)||{application:0,student:0,audit:0}:{application:0,student:0,audit:0};
      if(!full){
        localDocuments.push({documentId:docId,storedName,originalFileName:text(d.fileName)||null,relativePath:path.posix.join('data/uploads/admissions',storedName),exists:false,byteLength:null,sha256:null,declaredMime:declared,detectedMime:null,mimeValidation:'FILE_MISSING',applicationReferenceCount:counts.application,studentReferenceCount:counts.student,auditLogReferenceCount:counts.audit});
        continue;
      }
      const bytes=fs.readFileSync(full), detected=detectMime(bytes);
      localDocuments.push({documentId:docId,storedName,originalFileName:text(d.fileName)||null,relativePath:path.relative(process.cwd(),full).split(path.sep).join('/'),exists:true,byteLength:bytes.length,sha256:sha(bytes),declaredMime:declared,detectedMime:detected,mimeValidation:mimeValidation(declared,detected),applicationReferenceCount:counts.application,studentReferenceCount:counts.student,auditLogReferenceCount:counts.audit});
    }

    const manifest={
      manifestVersion:1,
      generatedAt:new Date().toISOString(),
      source:{databaseFile:path.basename(databasePath),revision:Number(rows[0].revision)},
      scope:'DRY_RUN_ONLY_NO_UPLOAD_NO_DATABASE_MUTATION',
      dataUrlAssets:[...dataAssets.values()],
      invalidDataUrlReferences:dataUrlErrors,
      admissionDocuments:localDocuments,
      summary:{
        dataUrlReferenceCount:[...dataAssets.values()].reduce((n,a)=>n+a.references.length,0),
        uniqueDataUrlAssetCount:dataAssets.size,
        dataUrlMimeReviewCount:[...dataAssets.values()].flatMap(a=>a.references).filter(r=>r.validation!=='MATCH'&&r.validation!=='MATCH_ALIAS').length,
        admissionDocumentMetadataCount:localDocuments.length,
        availableAdmissionFiles:localDocuments.filter(d=>d.exists).length,
        missingAdmissionFiles:localDocuments.filter(d=>!d.exists).length,
        admissionMimeReviewCount:localDocuments.filter(d=>d.exists&&d.mimeValidation!=='MATCH'&&d.mimeValidation!=='MATCH_ALIAS').length,
        documentsLinkedToApplications:localDocuments.filter(d=>d.applicationReferenceCount>0).length,
        documentsLinkedToStudents:localDocuments.filter(d=>d.studentReferenceCount>0).length,
        documentsReferencedByAuditLogs:localDocuments.filter(d=>d.auditLogReferenceCount>0).length,
      },
      privacy:'This local-only manifest contains record IDs, original/stored filenames, relative file paths, and SHA-256 fingerprints. Keep it local; do not commit or share it publicly. It contains no Data URL payloads or file contents.',
      sideEffects:{sqliteOpenedReadOnly:true,sqliteWritesPerformed:false,filesUploaded:false,filesWrittenExceptManifest:true,neonConnectionOpened:false,cloudinaryConnectionOpened:false}
    };
    fs.mkdirSync(path.dirname(outputPath),{recursive:true});
    fs.writeFileSync(outputPath,JSON.stringify(manifest,null,2)+'\n',{encoding:'utf8',flag:'w'});
    console.log(JSON.stringify({
      status:'PASS',
      manifestWritten:true,
      outputFile:path.relative(process.cwd(),outputPath).split(path.sep).join('/'),
      sourceRevision:manifest.source.revision,
      summary:manifest.summary,
      privacy:'Only aggregate counts printed. The local manifest itself contains private record/file references and must not be committed or posted.',
      sqliteOpenedReadOnly:true,
      sqliteWritesPerformed:false,
      filesUploaded:false,
      neonConnectionOpened:false,
      cloudinaryConnectionOpened:false
    },null,2));
  } finally { db.close(); }
}
main();
