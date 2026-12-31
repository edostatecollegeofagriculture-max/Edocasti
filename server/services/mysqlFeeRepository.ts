import crypto from 'node:crypto';
import { createPool, type Pool, type PoolConnection } from 'mysql2/promise';
type Row = Record<string, any>;
let pool: Pool | null = null;
let expectedDatabase = '';
let poolIdentity = '';
function getPool(): Pool {
 const raw=(process.env.DATABASE_URL||'').trim(), expected=(process.env.EDOCASTI_EXPECTED_DATABASE_NAME||'').trim(), host=(process.env.EDOCASTI_EXPECTED_DATABASE_HOST||'').trim().toLowerCase();
 if(!raw||!expected||!host)throw new Error('MySQL fee repository requires an approved database host and name.');
 let u:URL;try{u=new URL(raw);}catch{throw new Error('MySQL fee repository DATABASE_URL is invalid.');}
 const name=decodeURIComponent(u.pathname.replace(/^\/+/,'')), remote=!['localhost','127.0.0.1','::1'].includes(u.hostname.toLowerCase());
 const identity=u.hostname.toLowerCase()+':'+(u.port||'3306')+'/'+name;
 if(!['mysql:','mysql2:'].includes(u.protocol)||u.hostname.toLowerCase()!==host||name!==expected)throw new Error('MySQL fee repository refused an unapproved database host or name.');
 if(remote&&process.env.MYSQL_SSL!=='true')throw new Error('TLS is required for remote MySQL fee repositories.');
 if(!pool){pool=createPool({host:u.hostname,port:u.port?Number(u.port):3306,user:decodeURIComponent(u.username),password:decodeURIComponent(u.password),database:name,waitForConnections:true,connectionLimit:5,queueLimit:0,connectTimeout:15000,enableKeepAlive:true,charset:'utf8mb4',timezone:'Z',...(remote||process.env.MYSQL_SSL==='true'?{ssl:{rejectUnauthorized:true}}:{})});expectedDatabase=expected;poolIdentity=identity;}
 else if(expectedDatabase!==expected||poolIdentity!==identity)throw new Error('MySQL fee repository identity changed while pool was active.');
 return pool;
}
async function getConnection():Promise<PoolConnection>{
 const c=await getPool().getConnection();try{const [r]=await c.query('SELECT DATABASE() AS database_name');if(String((r as Row[])[0]?.database_name||'')!==expectedDatabase)throw new Error('MySQL fee repository database identity verification failed.');return c;}catch(e){c.release();throw e;}
}
async function tx<T>(fn:(c:PoolConnection)=>Promise<T>):Promise<T>{
 for(let i=1;i<=3;i++){const c=await getConnection();try{await c.beginTransaction();const v=await fn(c);await c.commit();return v;}catch(e:any){await c.rollback().catch(()=>{});if(i<3&&(e?.errno===1213||e?.errno===1205))continue;throw e;}finally{c.release();}}
 throw new Error('MySQL fee transaction retry limit exceeded.');
}
async function audit(c:PoolConnection,actor:string,action:string,id:string|null,details:Record<string,any>,ip:string|null,resourceType='FEE_CATALOG_ITEM'){
 if(!actor.trim())throw new Error('Fee audit actor is required.');
 await c.execute('INSERT INTO fee_audit_logs (id,actor_user_id,action,resource_type,resource_id,details,ip_address) VALUES (?,?,?,?,?,?,?)',[crypto.randomUUID(),actor,action,resourceType,id,JSON.stringify(details),ip]);
}
const cols='id,name,amount,fee_type,category,is_active,description,fee_code,charge_mode,created_at,updated_at';
function map(r:Row){const n=Number(r.amount);if(!Number.isFinite(n))throw new Error('Invalid monetary value returned by MySQL.');const iso=(v:any)=>v instanceof Date?v.toISOString().replace(/\.\d{3}Z$/,'Z'):String(v??'');return{id:r.id,name:r.name,amount:Math.round(n*100)/100,feeType:r.fee_type,category:r.category,isActive:Boolean(r.is_active),description:r.description,feeCode:r.fee_code??null,chargeMode:r.charge_mode??null,createdAt:iso(r.created_at),updatedAt:iso(r.updated_at)};}
export async function listMysqlFeeCatalogItems(includeInactive=false){const c=await getConnection();try{const [r]=await c.execute('SELECT '+cols+' FROM fee_catalog WHERE (? = TRUE OR is_active = TRUE) ORDER BY created_at DESC,name ASC',[includeInactive]);return(r as Row[]).map(map);}finally{c.release();}}
export async function createMysqlFeeCatalogItem(p:{actorUserId:string;name:string;amount:number;feeType:string;category:string;description:string;feeCode:string|null;chargeMode?:string|null;ipAddress:string|null}){const id=crypto.randomUUID();return tx(async c=>{try{await c.execute('INSERT INTO fee_catalog (id,name,amount,fee_type,category,is_active,description,fee_code,charge_mode,created_at,updated_at) VALUES (?,?,?,?,?,TRUE,?,?,?,CURRENT_TIMESTAMP(3),CURRENT_TIMESTAMP(3))',[id,p.name,p.amount,p.feeType,p.category,p.description,p.feeCode,p.chargeMode??null]);}catch(e:any){if(e?.code==='ER_DUP_ENTRY'&&p.feeCode){const x:any=new Error('Another fee catalog item is already designated with code '+p.feeCode+'.');x.statusCode=409;throw x;}throw e;}const [r]=await c.execute('SELECT '+cols+' FROM fee_catalog WHERE id=?',[id]);const row=(r as Row[])[0];if(!row)throw new Error('Created fee catalog item could not be read back.');await audit(c,p.actorUserId,'FEE_CATALOG_CREATED',id,{name:p.name,amount:p.amount,feeType:p.feeType,category:p.category,feeCode:p.feeCode},p.ipAddress);return map(row);});}
export async function updateMysqlFeeCatalogItem(actor:string,id:string,u:Record<string,any>,ip:string|null){
 if('name'in u&&(typeof u.name!=='string'||!u.name.trim()||u.name.trim().length>255))throw new Error('Fee name must be non-empty text of at most 255 characters.');
 if('amount'in u&&(!Number.isFinite(Number(u.amount))||Number(u.amount)<=0||Math.round(Number(u.amount)*100)!==Number(u.amount)*100))throw new Error('Fee amount must be positive and have no more than two decimal places.');
 if('feeType'in u&&u.feeType!=='ONE_TIME'&&u.feeType!=='PER_SESSION')throw new Error('Invalid fee type.');
 if('category'in u&&u.category!=='COMPULSORY'&&u.category!=='OPTIONAL')throw new Error('Invalid fee category.');
 if('isActive'in u&&typeof u.isActive!=='boolean')throw new Error('Active status must be true or false.');
 if('description'in u&&typeof u.description!=='string')throw new Error('Fee description must be text.');
 if('description'in u&&u.description.length>5000)throw new Error('Description cannot exceed 5000 characters.');
  if('chargeMode'in u&&u.chargeMode!==null&&u.chargeMode!=='ACADEMIC'&&u.chargeMode!=='ON_REQUEST')throw new Error('Invalid fee charging mode.');
 return tx(async c=>{const [r]=await c.execute('SELECT '+cols+' FROM fee_catalog WHERE id=? FOR UPDATE',[id]);const row=(r as Row[])[0];if(!row)throw new Error('Fee catalog item was not found.');const old=map(row);if(old.feeCode&&'chargeMode'in u)throw new Error('Dedicated admission and document fee items must keep their designated workflow.');if('feeCode'in u&&u.feeCode!==old.feeCode){const e:any=new Error('Designated fee identifiers cannot be changed or reassigned through ordinary fee editing.');e.statusCode=400;throw e;}const name='name'in u?String(u.name).trim():old.name,amount='amount'in u?Number(u.amount):old.amount,type='feeType'in u?u.feeType:old.feeType,category='category'in u?u.category:old.category,active='isActive'in u?u.isActive:old.isActive,description='description'in u?String(u.description??'').trim():old.description,chargeMode='chargeMode'in u?u.chargeMode:old.chargeMode;await c.execute('UPDATE fee_catalog SET name=?,amount=?,fee_type=?,category=?,is_active=?,description=?,charge_mode=?,updated_at=CURRENT_TIMESTAMP(3) WHERE id=?',[name,amount,type,category,active,description,chargeMode,id]);const [out]=await c.execute('SELECT '+cols+' FROM fee_catalog WHERE id=?',[id]);const updated=(out as Row[])[0];if(!updated)throw new Error('Updated fee catalog item could not be read back.');await audit(c,actor,'FEE_CATALOG_UPDATED',id,{changedFields:['name','amount','feeType','category','isActive','description','chargeMode'].filter(k=>k in u),feeCode:old.feeCode},ip);return map(updated);});}
export async function designateMysqlFeeCatalogItem(actor:string,id:string,code:string,ip:string|null){return tx(async c=>{const [r]=await c.execute('SELECT '+cols+' FROM fee_catalog WHERE id=? FOR UPDATE',[id]);const row=(r as Row[])[0];if(!row)throw new Error('Fee catalog item was not found.');if(row.fee_code){const e:any=new Error('This fee catalog item already carries permanent designation '+row.fee_code+' and cannot be reassigned.');e.statusCode=409;throw e;}try{await c.execute('UPDATE fee_catalog SET fee_code=?,updated_at=CURRENT_TIMESTAMP(3) WHERE id=?',[code,id]);}catch(e:any){if(e?.code==='ER_DUP_ENTRY'){const x:any=new Error('Another fee catalog item is already designated with code '+code+'.');x.statusCode=409;throw x;}throw e;}const [out]=await c.execute('SELECT '+cols+' FROM fee_catalog WHERE id=?',[id]);const updated=(out as Row[])[0];if(!updated)throw new Error('Designated fee catalog item could not be read back.');await audit(c,actor,'FEE_CATALOG_DESIGNATED',id,{name:updated.name,feeCode:code,amount:Number(updated.amount)},ip);return map(updated);});}
export async function resolveMysqlDesignatedDocumentFee(code:string,label:string,factory:(code:string,status:number,message:string)=>Error){const c=await getConnection();try{const [r]=await c.execute('SELECT '+cols+' FROM fee_catalog WHERE fee_code=?',[code]);const rows=r as Row[];if(!rows.length)throw factory('DOCUMENT_FEE_NOT_DESIGNATED',409,label+' is not configured in the Bursary Fee Catalog.');if(rows.length!==1)throw factory('DOCUMENT_FEE_DUPLICATE_DESIGNATION',409,'Multiple Bursary Fee Catalog items are designated as '+code+'.');const row=rows[0];if(!row.is_active)throw factory('DOCUMENT_FEE_INACTIVE',409,label+' ('+code+') is currently inactive.');if(!Number.isFinite(Number(row.amount))||Number(row.amount)<=0)throw factory('DOCUMENT_FEE_INVALID_AMOUNT',409,label+' has an invalid monetary amount.');return map(row);}finally{c.release();}}
export async function resolveMysqlAcceptanceFeeAndObligation(p:{
 studentId:string;
 programmeId:string;
 session:string;
 level:string;
 factory:(code:string,status:number,message:string)=>Error;
}){
 const fail=p.factory;
 if(!p.studentId.trim()||!p.programmeId.trim()||!p.session.trim()||!p.level.trim()){
  throw fail('ACCEPTANCE_FEE_STUDENT_CONTEXT_MISSING',409,'The student identity, programme, admission session and level are required.');
 }

 return tx(async c=>{
  const [scheduleResult]=await c.execute(
   `SELECT id AS schedule_id,programme_id,session,level,status AS schedule_status,is_active AS schedule_is_active
      FROM program_fee_schedule
     WHERE programme_id=? AND session=? AND level=?
       AND status='PUBLISHED' AND is_active=TRUE
     FOR SHARE`,
   [p.programmeId,p.session,p.level]
  );
  const scheduleRows=scheduleResult as Row[];
  if(scheduleRows.length!==1){
   throw fail(
    scheduleRows.length===0?'ACCEPTANCE_FEE_SCHEDULE_NOT_CONFIGURED':'ACCEPTANCE_FEE_SCHEDULE_AMBIGUOUS',
    409,
    scheduleRows.length===0
     ?'No active published admission schedule exists for this student.'
     :'More than one active published admission schedule matches this student.'
   );
  }
  const schedule=scheduleRows[0];

  const [catalogResult]=await c.execute(
   `SELECT id,name,amount,fee_type,category,is_active,fee_code
      FROM fee_catalog
     WHERE fee_code='ACCEPTANCE_FEE' AND is_active=TRUE
     FOR SHARE`
  );
  const catalogRows=catalogResult as Row[];
  if(catalogRows.length!==1){
   throw fail(
    catalogRows.length===0?'ACCEPTANCE_FEE_NOT_CONFIGURED':'ACCEPTANCE_FEE_CATALOG_AMBIGUOUS',
    409,
    catalogRows.length===0
     ?'The active ACCEPTANCE_FEE catalogue item is not configured.'
     :'Multiple active ACCEPTANCE_FEE catalogue items are configured.'
   );
  }
  const catalog=catalogRows[0];
  const catalogAmount=moneyValue(catalog.amount);

  if(String(catalog.category||'').toUpperCase()!=='COMPULSORY'||
     String(catalog.fee_type||'').toUpperCase()!=='ONE_TIME'){
   throw fail('ACCEPTANCE_FEE_INVALID_CATALOG_TYPE',409,'The ACCEPTANCE_FEE catalog item must be compulsory and one-time.');
  }
  if(!Number.isFinite(catalogAmount)||catalogAmount<=0){
   throw fail('ACCEPTANCE_FEE_INVALID_AMOUNT',409,'The acceptance-fee catalogue amount is invalid.');
  }

  const [itemResult]=await c.execute(
   `SELECT si.fee_catalog_item_id,si.fee_category_snapshot,
           si.fee_type_snapshot,si.amount_override,si.base_amount_snapshot,
           fc.is_active AS catalog_is_active
      FROM program_fee_schedule_items si
      INNER JOIN fee_catalog fc ON fc.id=si.fee_catalog_item_id
     WHERE si.schedule_id=? AND si.fee_catalog_item_id=?
       AND fc.id=? AND fc.fee_code='ACCEPTANCE_FEE'
       AND fc.is_active=TRUE
       AND si.fee_category_snapshot='COMPULSORY'
       AND si.fee_type_snapshot='ONE_TIME'
     FOR SHARE`,
   [schedule.schedule_id,catalog.id,catalog.id]
  );
  const itemRows=itemResult as Row[];
  if(itemRows.length!==1){
   throw fail(
    itemRows.length===0?'ACCEPTANCE_FEE_SCHEDULE_NOT_CONFIGURED':'ACCEPTANCE_FEE_SCHEDULE_AMBIGUOUS',
    409,
    itemRows.length===0
     ?'The active published admission schedule does not contain the required compulsory one-time ACCEPTANCE_FEE.'
     :'The active published admission schedule contains multiple matching ACCEPTANCE_FEE items.'
   );
  }

  const item=itemRows[0];

  if(!Boolean(schedule.schedule_is_active)||
     String(schedule.schedule_status)!=='PUBLISHED'||
     !Boolean(item.catalog_is_active)||
     String(item.fee_catalog_item_id)!==String(catalog.id)){
   throw fail('ACCEPTANCE_FEE_INVALID_SCHEDULE',409,'The published schedule or active acceptance-fee catalogue item is invalid.');
  }

  const [obligationResult]=await c.execute(
   `SELECT o.id,o.student_id,o.programme_id,
           CASE WHEN o.source='DOCUMENT_REQUEST' THEN 'DOCUMENT REQUEST' ELSE o.session END AS session,
           o.level,o.fee_catalog_item_id,o.fee_name_snapshot,
           o.fee_type_snapshot,o.fee_category_snapshot,
           o.allocation_priority_snapshot,o.amount_due,o.amount_paid,
           o.balance,o.status,o.due_date,o.source,o.generated_at,
           fc.fee_code
      FROM student_fee_obligations o
      INNER JOIN fee_catalog fc ON fc.id=o.fee_catalog_item_id
     WHERE o.student_id=? AND o.fee_catalog_item_id=?
       AND fc.fee_code='ACCEPTANCE_FEE'
       AND o.source='ADMISSION'
       AND o.programme_id=? AND o.session=? AND o.level=?
       AND o.fee_category_snapshot='COMPULSORY'
       AND o.fee_type_snapshot='ONE_TIME'
     FOR SHARE`,
   [p.studentId,catalog.id,p.programmeId,p.session,p.level]
  );

  const obligationRows=obligationResult as Row[];
  if(obligationRows.length!==1){
   throw fail(
    obligationRows.length===0?'ACCEPTANCE_FEE_OBLIGATION_MISSING':'ACCEPTANCE_FEE_OBLIGATION_DUPLICATE',
    409,
    obligationRows.length===0
     ?'No admission acceptance-fee obligation exists for this student.'
     :'Multiple admission acceptance-fee obligations exist for this student.'
   );
  }

  const obligation=obligationRows[0];
  const amountDue=moneyValue(obligation.amount_due);
  if(!Number.isFinite(amountDue)||amountDue<=0){
   throw fail('ACCEPTANCE_FEE_OBLIGATION_INVALID_AMOUNT',409,'The existing acceptance-fee obligation has an invalid amount.');
  }

  return {
   catalog:{
    id:String(catalog.id),name:String(catalog.name),amount:catalogAmount,
    category:String(catalog.category||''),feeType:String(catalog.fee_type||''),
    feeCode:'ACCEPTANCE_FEE'
   },
   obligation
  };
 });
}
export async function resolveMysqlPublishedAcceptanceFeeSchedule(p:{
 programmeId:string;
 session:string;
 level:string;
 feeCatalogItemId:string;
 catalogAmount:number;
 factory:(code:string,status:number,message:string)=>Error;
}){
 const fail=p.factory;

 if(!p.programmeId.trim()||!p.session.trim()||!p.level.trim()||!p.feeCatalogItemId.trim()){
  throw fail('ACCEPTANCE_FEE_STUDENT_CONTEXT_MISSING',409,'The student programme, admission session, level and acceptance-fee catalogue identity are required.');
 }
 if(!Number.isFinite(p.catalogAmount)||p.catalogAmount<=0){
  throw fail('ACCEPTANCE_FEE_INVALID_AMOUNT',409,'The acceptance-fee catalogue amount is invalid.');
 }

 const c=await getConnection();
 try{
  // Count matching schedule headers independently of their fee items.
  const [scheduleResult]=await c.execute(
   `SELECT id AS schedule_id,
           programme_id,
           session,
           level,
           status AS schedule_status,
           is_active AS schedule_is_active
      FROM program_fee_schedule
     WHERE programme_id=?
       AND session=?
       AND level=?
       AND status='PUBLISHED'
       AND is_active=TRUE`,
   [p.programmeId,p.session,p.level]
  );

  const scheduleRows=scheduleResult as Row[];
  if(scheduleRows.length!==1){
   throw fail(
    scheduleRows.length===0?'ACCEPTANCE_FEE_SCHEDULE_NOT_CONFIGURED':'ACCEPTANCE_FEE_SCHEDULE_AMBIGUOUS',
    409,
    scheduleRows.length===0
     ?'No active published admission schedule exists for this student.'
     :'More than one active published admission schedule matches this student.'
   );
  }

  const schedule=scheduleRows[0];

  // Require exactly one qualifying acceptance-fee item in that schedule.
  const [itemResult]=await c.execute(
   `SELECT si.fee_catalog_item_id,
           si.fee_category_snapshot,
           si.fee_type_snapshot,
           si.amount_override,
           si.base_amount_snapshot,
           fc.amount AS catalog_amount,
           fc.is_active AS catalog_is_active
      FROM program_fee_schedule_items si
      INNER JOIN fee_catalog fc ON fc.id=si.fee_catalog_item_id
     WHERE si.schedule_id=?
       AND si.fee_catalog_item_id=?
       AND fc.id=?
       AND fc.fee_code='ACCEPTANCE_FEE'
       AND fc.is_active=TRUE
       AND si.fee_category_snapshot='COMPULSORY'
       AND si.fee_type_snapshot='ONE_TIME'`,
    [schedule.schedule_id,p.feeCatalogItemId,p.feeCatalogItemId]
  );

  const itemRows=itemResult as Row[];
  if(itemRows.length!==1){
   throw fail(
    itemRows.length===0?'ACCEPTANCE_FEE_SCHEDULE_NOT_CONFIGURED':'ACCEPTANCE_FEE_SCHEDULE_AMBIGUOUS',
    409,
    itemRows.length===0
     ?'The active published admission schedule does not contain the required compulsory one-time ACCEPTANCE_FEE.'
     :'The active published admission schedule contains multiple matching ACCEPTANCE_FEE items.'
   );
  }

  const item=itemRows[0];
  if(
   !Boolean(schedule.schedule_is_active)||
   String(schedule.schedule_status)!=='PUBLISHED'||
   !Boolean(item.catalog_is_active)||
   String(item.fee_catalog_item_id)!==p.feeCatalogItemId
  ){
   throw fail(
    'ACCEPTANCE_FEE_INVALID_SCHEDULE',
    409,
    'The published schedule or active acceptance-fee catalogue item is invalid.'
   );
  }

  return {
   scheduleId:String(schedule.schedule_id),
   programmeId:String(schedule.programme_id),
   session:String(schedule.session),
   level:String(schedule.level),
   amount:p.catalogAmount
  };
 }finally{
  c.release();
 }
}
export async function deleteMysqlFeeCatalogItem(id:string,actor:string,ip:string|null){return tx(async c=>{const [r]=await c.execute('SELECT id FROM fee_catalog WHERE id=? FOR UPDATE',[id]);if(!(r as Row[]).length)throw new Error('Fee catalog item was not found.');const [u]=await c.execute('SELECT (EXISTS(SELECT 1 FROM program_fee_schedule_items WHERE fee_catalog_item_id=?) OR EXISTS(SELECT 1 FROM student_fee_obligations WHERE fee_catalog_item_id=?)) AS is_used',[id,id]);if(Boolean((u as Row[])[0]?.is_used)){await c.execute('UPDATE fee_catalog SET is_active=FALSE,updated_at=CURRENT_TIMESTAMP(3) WHERE id=?',[id]);await audit(c,actor,'FEE_CATALOG_DEACTIVATED',id,{reason:'Item is referenced by a schedule or student obligation.'},ip);return{id,deleted:false,deactivated:true};}await c.execute('DELETE FROM fee_catalog WHERE id=?',[id]);await audit(c,actor,'FEE_CATALOG_DELETED',id,{},ip);return{id,deleted:true,deactivated:false};});}
export async function closeMysqlFeeRepository(){if(pool){const p=pool;pool=null;expectedDatabase='';poolIdentity='';await p.end();}}


function mapSchedule(row:Row){return{id:String(row.id),programmeId:String(row.programme_id),session:String(row.session),level:String(row.level),status:String(row.status),isActive:Boolean(row.is_active),createdAt:row.created_at instanceof Date?row.created_at.toISOString():String(row.created_at??''),publishedAt:row.published_at instanceof Date?row.published_at.toISOString():row.published_at?String(row.published_at):null,createdBy:String(row.created_by),itemCount:Number(row.item_count),totalAmount:Number(row.total_amount)};}
function mapScheduleItem(row:Row){const base=Number(row.base_amount_snapshot),over=row.amount_override===null||row.amount_override===undefined?null:Number(row.amount_override);return{id:String(row.id),scheduleId:String(row.schedule_id),feeCatalogItemId:String(row.fee_catalog_item_id),baseAmountSnapshot:base,amountOverride:over,effectiveAmount:over===null?base:over,feeNameSnapshot:String(row.fee_name_snapshot),feeCategorySnapshot:row.fee_category_snapshot,feeTypeSnapshot:row.fee_type_snapshot,allocationPriority:Number(row.allocation_priority)};}
async function lockDraft(c:PoolConnection,id:string){const [r]=await c.execute('SELECT id,status,is_active FROM program_fee_schedule WHERE id=? FOR UPDATE',[id]);const row=(r as Row[])[0];if(!row)throw new Error('Fee schedule was not found.');if(row.status!=='DRAFT')throw new Error('Published schedules cannot be edited. Unpublish the schedule first.');return row;}
const scheduleSummarySql="SELECT s.id,s.programme_id,s.session,s.level,s.status,s.is_active,s.created_at,s.published_at,s.created_by,COUNT(si.id) AS item_count,COALESCE(SUM(COALESCE(si.amount_override,si.base_amount_snapshot)),0) AS total_amount FROM program_fee_schedule s LEFT JOIN program_fee_schedule_items si ON si.schedule_id=s.id ";
export async function listMysqlProgramFeeSchedules(includeInactive=false){const c=await getConnection();try{const [r]=await c.execute(scheduleSummarySql+'WHERE (?=TRUE OR s.is_active=TRUE) GROUP BY s.id ORDER BY s.created_at DESC',[includeInactive]);return(r as Row[]).map(mapSchedule);}finally{c.release();}}
export async function getMysqlProgramFeeSchedule(id:string){const c=await getConnection();try{const [s]=await c.execute(scheduleSummarySql+'WHERE s.id=? GROUP BY s.id',[id]);const row=(s as Row[])[0];if(!row)throw new Error('Fee schedule was not found.');const [items]=await c.execute("SELECT * FROM program_fee_schedule_items WHERE schedule_id=? ORDER BY CASE fee_category_snapshot WHEN 'COMPULSORY' THEN 0 ELSE 1 END,allocation_priority ASC,fee_name_snapshot ASC",[id]);return{schedule:mapSchedule(row),items:(items as Row[]).map(mapScheduleItem)};}finally{c.release();}}
export async function createMysqlProgramFeeSchedule(p:{programmeId:string;session:string;level:string;actorUserId:string;ipAddress:string|null}){const id=crypto.randomUUID();return tx(async c=>{try{await c.execute("INSERT INTO program_fee_schedule (id,programme_id,session,level,status,is_active,created_at,created_by) VALUES (?,?,?,?,'DRAFT',TRUE,CURRENT_TIMESTAMP(3),?)",[id,p.programmeId,p.session,p.level,p.actorUserId]);}catch(e:any){if(e?.code==='ER_DUP_ENTRY'){const x:any=new Error('An active schedule already exists for this programme, session and level. Deactivate it before creating another.');x.statusCode=409;throw x;}throw e;}await audit(c,p.actorUserId,'FEE_SCHEDULE_CREATED',id,{programmeId:p.programmeId,session:p.session,level:p.level},p.ipAddress,'PROGRAM_FEE_SCHEDULE');return{id};});}
export async function addMysqlFeeScheduleItem(p:{scheduleId:string;feeCatalogItemId:string;amountOverride:number|null;allocationPriority:number;actorUserId:string;ipAddress:string|null}){const id=crypto.randomUUID();return tx(async c=>{await lockDraft(c,p.scheduleId);const [rows]=await c.execute('SELECT id,name,amount,fee_type,category FROM fee_catalog WHERE id=? AND is_active=TRUE FOR SHARE',[p.feeCatalogItemId]);const fee=(rows as Row[])[0];if(!fee)throw new Error('Active fee catalog item was not found.');const base=Number(fee.amount),effective=p.amountOverride??base;await c.execute('INSERT INTO program_fee_schedule_items (id,schedule_id,fee_catalog_item_id,amount_override,base_amount_snapshot,fee_name_snapshot,fee_category_snapshot,fee_type_snapshot,allocation_priority) VALUES (?,?,?,?,?,?,?,?,?)',[id,p.scheduleId,p.feeCatalogItemId,p.amountOverride,base,fee.name,fee.category,fee.fee_type,p.allocationPriority]);await audit(c,p.actorUserId,'FEE_SCHEDULE_ITEM_ADDED',p.scheduleId,{scheduleItemId:id,feeCatalogItemId:p.feeCatalogItemId,baseAmountSnapshot:base,amountOverride:p.amountOverride,effectiveAmount:effective,allocationPriority:p.allocationPriority},p.ipAddress,'PROGRAM_FEE_SCHEDULE');return{id,effectiveAmount:effective};});}
export async function updateMysqlFeeScheduleItem(p:{scheduleId:string;itemId:string;amountOverride?:number|null;allocationPriority?:number;actorUserId:string;ipAddress:string|null}){return tx(async c=>{await lockDraft(c,p.scheduleId);const [rows]=await c.execute('SELECT id,base_amount_snapshot,amount_override,allocation_priority FROM program_fee_schedule_items WHERE id=? AND schedule_id=? FOR UPDATE',[p.itemId,p.scheduleId]);const row=(rows as Row[])[0];if(!row)throw new Error('Schedule item was not found.');const over=p.amountOverride===undefined?(row.amount_override===null?null:Number(row.amount_override)):p.amountOverride,priority=p.allocationPriority===undefined?Number(row.allocation_priority):p.allocationPriority;await c.execute('UPDATE program_fee_schedule_items SET amount_override=?,allocation_priority=? WHERE id=? AND schedule_id=?',[over,priority,p.itemId,p.scheduleId]);const effective=over===null?Number(row.base_amount_snapshot):over;await audit(c,p.actorUserId,'FEE_SCHEDULE_ITEM_UPDATED',p.scheduleId,{scheduleItemId:p.itemId,amountOverride:over,allocationPriority:priority,effectiveAmount:effective,changedAmountOverride:p.amountOverride!==undefined,changedAllocationPriority:p.allocationPriority!==undefined},p.ipAddress,'PROGRAM_FEE_SCHEDULE');return{id:p.itemId,effectiveAmount:effective};});}
export async function removeMysqlFeeScheduleItem(p:{scheduleId:string;itemId:string;actorUserId:string;ipAddress:string|null}){return tx(async c=>{await lockDraft(c,p.scheduleId);const [rows]=await c.execute('SELECT id,fee_catalog_item_id FROM program_fee_schedule_items WHERE id=? AND schedule_id=? FOR UPDATE',[p.itemId,p.scheduleId]);const row=(rows as Row[])[0];if(!row)throw new Error('Schedule item was not found.');await c.execute('DELETE FROM program_fee_schedule_items WHERE id=? AND schedule_id=?',[p.itemId,p.scheduleId]);await audit(c,p.actorUserId,'FEE_SCHEDULE_ITEM_REMOVED',p.scheduleId,{scheduleItemId:p.itemId,feeCatalogItemId:row.fee_catalog_item_id},p.ipAddress,'PROGRAM_FEE_SCHEDULE');return{id:p.itemId,removed:true};});}
export async function cloneMysqlProgramFeeSchedule(p:{sourceScheduleId:string;programmeId:string;session:string;level:string;actorUserId:string;ipAddress:string|null}){const id=crypto.randomUUID();return tx(async c=>{const [srcRows]=await c.execute('SELECT id,programme_id,session,level FROM program_fee_schedule WHERE id=? FOR SHARE',[p.sourceScheduleId]);const src=(srcRows as Row[])[0];if(!src)throw new Error('Source fee schedule was not found.');const programmeId=p.programmeId||String(src.programme_id),session=p.session||String(src.session),level=p.level||String(src.level);await c.execute("INSERT INTO program_fee_schedule (id,programme_id,session,level,status,is_active,created_at,created_by) VALUES (?,?,?,?,'DRAFT',FALSE,CURRENT_TIMESTAMP(3),?)",[id,programmeId,session,level,p.actorUserId]);const [items]=await c.execute('SELECT * FROM program_fee_schedule_items WHERE schedule_id=?',[p.sourceScheduleId]);for(const item of items as Row[]){await c.execute('INSERT INTO program_fee_schedule_items (id,schedule_id,fee_catalog_item_id,amount_override,base_amount_snapshot,fee_name_snapshot,fee_category_snapshot,fee_type_snapshot,allocation_priority) VALUES (?,?,?,?,?,?,?,?,?)',[crypto.randomUUID(),id,item.fee_catalog_item_id,item.amount_override,item.base_amount_snapshot,item.fee_name_snapshot,item.fee_category_snapshot,item.fee_type_snapshot,item.allocation_priority]);}await audit(c,p.actorUserId,'FEE_SCHEDULE_CLONED',id,{sourceScheduleId:p.sourceScheduleId,programmeId,session,level,isActive:false},p.ipAddress,'PROGRAM_FEE_SCHEDULE');return{id,isActive:false};});}
export async function publishMysqlProgramFeeSchedule(id:string,actor:string,ip:string|null){return tx(async c=>{const [r]=await c.execute('SELECT id,status,is_active FROM program_fee_schedule WHERE id=? FOR UPDATE',[id]);const row=(r as Row[])[0];if(!row)throw new Error('Fee schedule was not found.');if(!row.is_active)throw new Error('Activate the schedule before publishing it.');if(row.status==='PUBLISHED')throw new Error('This fee schedule is already published.');const [n]=await c.execute('SELECT COUNT(*) AS count FROM program_fee_schedule_items WHERE schedule_id=?',[id]);if(Number((n as Row[])[0].count)<1)throw new Error('Add at least one fee item before publishing the schedule.');await c.execute("UPDATE program_fee_schedule SET status='PUBLISHED',published_at=CURRENT_TIMESTAMP(3) WHERE id=?",[id]);await audit(c,actor,'FEE_SCHEDULE_PUBLISHED',id,{status:'PUBLISHED'},ip,'PROGRAM_FEE_SCHEDULE');return{id,status:'PUBLISHED'};});}
export async function unpublishMysqlProgramFeeSchedule(id:string,actor:string,ip:string|null){return tx(async c=>{const [r]=await c.execute('SELECT id,status FROM program_fee_schedule WHERE id=? FOR UPDATE',[id]);const row=(r as Row[])[0];if(!row)throw new Error('Fee schedule was not found.');if(row.status!=='PUBLISHED')throw new Error('Only published schedules can be unpublished.');await c.execute("UPDATE program_fee_schedule SET status='DRAFT',published_at=NULL WHERE id=?",[id]);await audit(c,actor,'FEE_SCHEDULE_UNPUBLISHED',id,{status:'DRAFT'},ip,'PROGRAM_FEE_SCHEDULE');return{id,status:'DRAFT'};});}
export async function setMysqlFeeScheduleActive(id:string,active:boolean,actor:string,ip:string|null){return tx(async c=>{const [r]=await c.execute('SELECT id,status,is_active FROM program_fee_schedule WHERE id=? FOR UPDATE',[id]);const row=(r as Row[])[0];if(!row)throw new Error('Fee schedule was not found.');if(Boolean(row.is_active)===active)throw new Error(active?'This schedule is already active.':'This schedule is already inactive.');if(active&&row.status!=='DRAFT')throw new Error('An inactive schedule must be a draft before it can be activated.');try{if(active)await c.execute('UPDATE program_fee_schedule SET is_active=TRUE WHERE id=?',[id]);else await c.execute("UPDATE program_fee_schedule SET is_active=FALSE,status='DRAFT',published_at=NULL WHERE id=?",[id]);}catch(e:any){if(e?.code==='ER_DUP_ENTRY'){const x:any=new Error('Another active schedule already exists for this programme, session and level. Deactivate it first.');x.statusCode=409;throw x;}throw e;}await audit(c,actor,active?'FEE_SCHEDULE_ACTIVATED':'FEE_SCHEDULE_DEACTIVATED',id,{isActive:active,status:'DRAFT'},ip,'PROGRAM_FEE_SCHEDULE');return{id,isActive:active};});}


export async function getMysqlStudentFees(studentId:string){const conn=await getConnection();try{const [rows]=await conn.execute(`SELECT o.id,o.student_id,o.programme_id,CASE WHEN o.source='DOCUMENT_REQUEST' THEN 'DOCUMENT REQUEST' ELSE o.session END AS session,o.level,o.fee_catalog_item_id,o.fee_name_snapshot,o.fee_type_snapshot,o.fee_category_snapshot,o.allocation_priority_snapshot,o.amount_due,o.amount_paid,o.balance,o.status,o.due_date,o.source,o.generated_at,c.fee_code FROM student_fee_obligations o INNER JOIN fee_catalog c ON c.id=o.fee_catalog_item_id WHERE o.student_id=? ORDER BY o.session DESC,o.allocation_priority_snapshot ASC,o.generated_at ASC,o.id ASC`,[studentId]);return rows;}finally{conn.release();}}
export async function getMysqlStudentPaymentHistory(studentId:string){const conn=await getConnection();try{const [payments]=await conn.execute('SELECT p.id,p.receipt_number,p.student_id,p.amount,p.method,p.recorded_by,p.recorded_at,p.notes,p.session,p.allocation_category,p.fee_catalog_item_id FROM student_payments p WHERE p.student_id=? ORDER BY p.recorded_at DESC,p.id DESC',[studentId]);const [allocations]=await conn.execute('SELECT a.id,a.payment_id,a.obligation_id,a.fee_catalog_item_id,a.fee_name_snapshot,a.fee_category_snapshot,a.amount_allocated FROM student_payment_allocations a INNER JOIN student_payments p ON p.id=a.payment_id WHERE p.student_id=? ORDER BY p.recorded_at DESC,a.id ASC',[studentId]);return{payments,allocations};}finally{conn.release();}}
function receiptNumber(){const day=new Date().toISOString().slice(0,10).replace(/-/g,'');return'EDO-FEE-'+day+'-'+crypto.randomBytes(5).toString('hex').toUpperCase();}
function moneyValue(value:any){const n=Number(value);if(!Number.isFinite(n))throw new Error('Invalid monetary value returned by MySQL.');return Math.round(n*100)/100;}
function paymentResponse(row:Row,allocations:Row[]){return{id:row.id,receiptNumber:row.receipt_number,studentId:row.student_id,amount:moneyValue(row.amount),method:row.method,recordedBy:row.recorded_by,recordedAt:row.recorded_at instanceof Date?row.recorded_at.toISOString():String(row.recorded_at),allocations:allocations.map(a=>({obligationId:a.obligation_id,feeCatalogItemId:a.fee_catalog_item_id,feeName:a.fee_name_snapshot,category:a.fee_category_snapshot,amountAllocated:moneyValue(a.amount_allocated)}))};}
async function existingPayment(idem:string,p:{studentId:string;amount:number;method:string;recordedBy:string;notes:string;session:string|null;allocationCategory:string|null;feeCatalogItemId:string|null}){
 const conn=await getConnection();try{const [rows]=await conn.execute('SELECT id,receipt_number,student_id,amount,method,recorded_by,recorded_at,notes,session,allocation_category,fee_catalog_item_id FROM student_payments WHERE idempotency_key=?',[idem]);const row=(rows as Row[])[0];if(!row)return null;const same=row.student_id===p.studentId&&moneyValue(row.amount)===p.amount&&row.method===p.method&&row.recorded_by===p.recordedBy&&(row.notes||null)===p.notes&&(row.session||null)===p.session&&(row.allocation_category||null)===p.allocationCategory&&(row.fee_catalog_item_id||null)===p.feeCatalogItemId;if(!same)throw new Error('This idempotency key has already been used for a different payment request.');const [alloc]=await conn.execute('SELECT obligation_id,fee_catalog_item_id,fee_name_snapshot,fee_category_snapshot,amount_allocated FROM student_payment_allocations WHERE payment_id=? ORDER BY id',[row.id]);return paymentResponse(row,alloc as Row[]);}finally{conn.release();}
}
export async function recordMysqlFeePayment(p:{studentId:string;amount:number;method:string;recordedBy:string;idempotencyKey:string;notes:string;session:string|null;allocationCategory:string|null;feeCatalogItemId:string|null;ipAddress:string|null}){
 if(!p.studentId||!p.recordedBy||!p.method||!p.idempotencyKey)throw new Error('Student, payment method, recording user and idempotency key are required.');
 if(!Number.isFinite(p.amount)||p.amount<=0||Math.round(p.amount*100)!==p.amount*100)throw new Error('Payment amount must be positive and have no more than two decimal places.');
 if(!p.notes.trim()||p.notes.length>500)throw new Error('Payment evidence or receipt reference is required.');
 if(p.allocationCategory&&p.feeCatalogItemId)throw new Error('Select either a payment category or an individual fee item, not both.');
 const request={studentId:p.studentId,amount:p.amount,method:p.method,recordedBy:p.recordedBy,notes:p.notes,session:p.session,allocationCategory:p.allocationCategory,feeCatalogItemId:p.feeCatalogItemId};
 try{
  return await tx(async conn=>{
   const [existingRows]=await conn.execute('SELECT id,receipt_number,student_id,amount,method,recorded_by,recorded_at,notes,session,allocation_category,fee_catalog_item_id FROM student_payments WHERE idempotency_key=? FOR UPDATE',[p.idempotencyKey]);
   const existing=(existingRows as Row[])[0];
   if(existing){const same=existing.student_id===p.studentId&&moneyValue(existing.amount)===p.amount&&existing.method===p.method&&existing.recorded_by===p.recordedBy&&(existing.notes||null)===p.notes&&(existing.session||null)===p.session&&(existing.allocation_category||null)===p.allocationCategory&&(existing.fee_catalog_item_id||null)===p.feeCatalogItemId;if(!same)throw new Error('This idempotency key has already been used for a different payment request.');const [alloc]=await conn.execute('SELECT obligation_id,fee_catalog_item_id,fee_name_snapshot,fee_category_snapshot,amount_allocated FROM student_payment_allocations WHERE payment_id=? ORDER BY id',[existing.id]);return paymentResponse(existing,alloc as Row[]);}
   let sql='SELECT id,fee_catalog_item_id,fee_name_snapshot,fee_category_snapshot,allocation_priority_snapshot,amount_due,amount_paid,balance,due_date,generated_at,source FROM student_fee_obligations WHERE student_id=? AND balance>0';
   const args:any[]=[p.studentId];
   if(p.allocationCategory){sql+=' AND fee_category_snapshot=?';args.push(p.allocationCategory);}
   if(p.feeCatalogItemId){sql+=' AND fee_catalog_item_id=?';args.push(p.feeCatalogItemId);}
   sql+=" ORDER BY CASE fee_category_snapshot WHEN 'COMPULSORY' THEN 0 ELSE 1 END,allocation_priority_snapshot,(due_date IS NULL),due_date,generated_at,id FOR UPDATE";
   const [obRows]=await conn.execute(sql,args);const obligations=obRows as Row[];
   const total=Math.round(obligations.reduce((sum,o)=>sum+moneyValue(o.balance),0)*100)/100;
   if(p.amount>total)throw new Error('Payment exceeds the student outstanding balance of '+total.toFixed(2)+'.');
   if(total<=0)throw new Error('This student has no outstanding fee obligations.');
   const id=crypto.randomUUID(),receipt=receiptNumber(),recordedAt=new Date();
   await conn.execute('INSERT INTO student_payments (id,receipt_number,idempotency_key,student_id,amount,method,recorded_by,recorded_at,notes,session,allocation_category,fee_catalog_item_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',[id,receipt,p.idempotencyKey,p.studentId,p.amount,p.method,p.recordedBy,recordedAt,p.notes,p.session,p.allocationCategory,p.feeCatalogItemId]);
   let remaining=p.amount;const allocations:Row[]=[];
   for(const ob of obligations){if(remaining<=0)break;const balance=moneyValue(ob.balance),allocated=Math.round(Math.min(balance,remaining)*100)/100;if(allocated<=0)continue;const paid=Math.round((moneyValue(ob.amount_paid)+allocated)*100)/100,newBalance=Math.round((balance-allocated)*100)/100,status=newBalance===0?'PAID':paid>0?'PARTIALLY_PAID':'UNPAID';
    await conn.execute('UPDATE student_fee_obligations SET amount_paid=?,balance=?,status=? WHERE id=?',[paid,newBalance,status,ob.id]);
    if(String(ob.source)==='DOCUMENT_REQUEST'&&newBalance===0)await conn.execute("UPDATE student_document_requests SET status='ISSUED',issued_at=CURRENT_TIMESTAMP(3) WHERE fee_obligation_id=? AND status IN ('PENDING_PAYMENT','PAID')",[ob.id]);
    const allocationId=crypto.randomUUID();await conn.execute('INSERT INTO student_payment_allocations (id,payment_id,obligation_id,fee_catalog_item_id,fee_name_snapshot,fee_category_snapshot,amount_allocated) VALUES (?,?,?,?,?,?,?)',[allocationId,id,ob.id,ob.fee_catalog_item_id,ob.fee_name_snapshot,ob.fee_category_snapshot,allocated]);
    allocations.push({obligation_id:ob.id,fee_catalog_item_id:ob.fee_catalog_item_id,fee_name_snapshot:ob.fee_name_snapshot,fee_category_snapshot:ob.fee_category_snapshot,amount_allocated:allocated});remaining=Math.round((remaining-allocated)*100)/100;
   }
   if(remaining!==0)throw new Error('Payment could not be fully allocated across student fee obligations.');
   await audit(conn,p.recordedBy,'STUDENT_FEE_PAYMENT_RECORDED',id,{receiptNumber:receipt,studentId:p.studentId,amount:p.amount,method:p.method,allocationCategory:p.allocationCategory,feeCatalogItemId:p.feeCatalogItemId,allocationCount:allocations.length,evidenceReferenceProvided:true},p.ipAddress,'STUDENT_PAYMENT');
   return paymentResponse({id,receipt_number:receipt,student_id:p.studentId,amount:p.amount,method:p.method,recorded_by:p.recordedBy,recorded_at:recordedAt},allocations);
  });
 }catch(error:any){
  if(error?.code==='ER_DUP_ENTRY'){const replay=await existingPayment(p.idempotencyKey,request);if(replay)return replay;throw new Error('This payment request may already have been processed. Check its idempotency key before retrying.');}
  throw error;
 }
}


export async function generateMysqlStudentFeeObligations(studentId:string,programmeId:string,session:string,level:string,source:'ADMISSION'|'NEW_SESSION',actor:string,ipAddress:string|null){
 return tx(async conn=>{
  const [scheduleRows]=await conn.execute("SELECT id FROM program_fee_schedule WHERE programme_id=? AND session=? AND level=? AND status='PUBLISHED' AND is_active=TRUE FOR SHARE",[programmeId,session,level]);
  const schedule=(scheduleRows as Row[])[0];if(!schedule)throw new Error('No active published fee schedule exists for this programme, session and level.');
  const [candidateRows]=await conn.execute("SELECT si.fee_catalog_item_id,si.fee_name_snapshot,si.fee_category_snapshot,si.fee_type_snapshot,si.allocation_priority,si.amount_override,si.base_amount_snapshot,fc.amount AS catalog_amount,fc.is_active AS catalog_is_active,fc.fee_code FROM program_fee_schedule_items si LEFT JOIN fee_catalog fc ON fc.id=si.fee_catalog_item_id WHERE si.schedule_id=? "+(source==='NEW_SESSION'?"AND si.fee_type_snapshot='PER_SESSION'":'')+" ORDER BY si.allocation_priority,si.fee_catalog_item_id",[schedule.id]);
  const candidates=candidateRows as Row[];
   for(const item of candidates){
    const catalogAmount=Number(item.catalog_amount);
    if(Number(item.catalog_is_active)!==1||!Number.isFinite(catalogAmount)||catalogAmount<=0){
     throw new Error('A scheduled fee item is missing an active Fee Item catalogue entry with a valid amount. Correct the catalogue before generating student obligations.');
    }
   }if(!candidates.length)throw new Error(source==='ADMISSION'?'The published schedule has no fee items.':'The published schedule has no per-session fee items for this session.');
  if(source==='ADMISSION'){const acceptance=candidates.find(item=>String(item.fee_code||'')==='ACCEPTANCE_FEE');if(!acceptance||String(acceptance.fee_category_snapshot)!=='COMPULSORY'||String(acceptance.fee_type_snapshot)!=='ONE_TIME')throw new Error('The published admission fee schedule must include ACCEPTANCE_FEE as a compulsory, one-time catalog item before student obligations can be activated.');}
  const obligationIds:string[]=[];let total=0;
  for(const item of candidates){
   const id=crypto.randomUUID(),amount=moneyValue(item.catalog_amount);
   try{
    await conn.execute("INSERT INTO student_fee_obligations (id,student_id,programme_id,session,level,fee_catalog_item_id,fee_name_snapshot,fee_category_snapshot,fee_type_snapshot,allocation_priority_snapshot,amount_due,amount_paid,balance,status,due_date,source,generated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,0,?,'UNPAID',NULL,?,CURRENT_TIMESTAMP(3))",[id,studentId,programmeId,session,level,item.fee_catalog_item_id,item.fee_name_snapshot,item.fee_category_snapshot,item.fee_type_snapshot,item.allocation_priority,amount,amount,source]);
    obligationIds.push(id);total=Math.round((total+amount)*100)/100;
   }catch(error:any){
     if(error?.code==='ER_DUP_ENTRY'){
      const [existing]=await conn.execute(
       "SELECT id FROM student_fee_obligations WHERE student_id=? AND fee_catalog_item_id=? AND ((?='ONE_TIME' AND fee_type_snapshot='ONE_TIME') OR (?='PER_SESSION' AND fee_type_snapshot='PER_SESSION' AND session=?)) LIMIT 1 FOR UPDATE",
       [studentId,item.fee_catalog_item_id,item.fee_type_snapshot,item.fee_type_snapshot,session]
      );
      if((existing as Row[]).length)continue;
     }
     throw error;
    }
  }
  const generatedCount=obligationIds.length,skippedCount=candidates.length-generatedCount;
  if(generatedCount>0)await audit(conn,actor,'STUDENT_FEE_OBLIGATIONS_GENERATED',studentId,{scheduleId:schedule.id,programmeId,session,level,source,generatedCount,skippedCount,totalAmount:total},ipAddress,'STUDENT');
  return{studentId,scheduleId:schedule.id,session,source,generatedCount,skippedCount,totalAmount:total,obligationIds};
 });
}


export async function activateMysqlAdmissionFeeObligations(p:{applicationId:string;studentId:string;programmeId:string;session:string;level:string;activatedBy:string;ipAddress:string|null}){
 const lockConn=await getConnection(),lockName='edocasti-admission-'+crypto.createHash('sha256').update(p.applicationId).digest('hex').slice(0,40);let locked=false;
 try{
  const [lockRows]=await lockConn.execute('SELECT GET_LOCK(?,15) AS acquired',[lockName]);if(Number((lockRows as Row[])[0]?.acquired)!==1)throw new Error('Admission fee activation is already being processed. Retry shortly.');locked=true;
  const already=await tx(async conn=>{
   await conn.execute("INSERT INTO admission_fee_activation_ledger (application_id,student_id,programme_id,academic_session,level,status,activated_by) VALUES (?,?,?,?,?,'PENDING',?) ON DUPLICATE KEY UPDATE application_id=application_id",[p.applicationId,p.studentId,p.programmeId,p.session,p.level,p.activatedBy]);
   const [rows]=await conn.execute('SELECT application_id,student_id,programme_id,academic_session,level,status FROM admission_fee_activation_ledger WHERE application_id=? FOR UPDATE',[p.applicationId]);const row=(rows as Row[])[0];if(!row)throw new Error('Admission activation ledger record could not be loaded.');
   if(row.student_id!==p.studentId||row.programme_id!==p.programmeId||row.academic_session!==p.session||row.level!==p.level)throw new Error('Admission activation details do not match the existing ledger record.');
   if(row.status==='COMPLETED')return true;
   await conn.execute("UPDATE admission_fee_activation_ledger SET status='PENDING',attempts=attempts+1,last_error=NULL,completed_at=NULL,updated_at=CURRENT_TIMESTAMP(3) WHERE application_id=?",[p.applicationId]);
   await audit(conn,p.activatedBy,'ADMISSION_FEE_ACTIVATION_STARTED',p.applicationId,{studentId:p.studentId,programmeId:p.programmeId,session:p.session,level:p.level},p.ipAddress,'ADMISSION_FEE_ACTIVATION');return false;
  });
  if(already)return{applicationId:p.applicationId,studentId:p.studentId,status:'COMPLETED',alreadyCompleted:true,obligations:null};
  let obligations:any;
  try{obligations=await generateMysqlStudentFeeObligations(p.studentId,p.programmeId,p.session,p.level,'ADMISSION',p.activatedBy,p.ipAddress);}
  catch(error){await tx(async conn=>{await conn.execute("UPDATE admission_fee_activation_ledger SET status='FAILED',last_error='FEE_OBLIGATION_GENERATION_FAILED',completed_at=NULL,updated_at=CURRENT_TIMESTAMP(3) WHERE application_id=?",[p.applicationId]);await audit(conn,p.activatedBy,'ADMISSION_FEE_ACTIVATION_FAILED',p.applicationId,{studentId:p.studentId,errorCode:'FEE_OBLIGATION_GENERATION_FAILED'},p.ipAddress,'ADMISSION_FEE_ACTIVATION');});throw new Error('Fee obligation generation failed. The admission activation is recorded for retry.');}
  await tx(async conn=>{const [result]=await conn.execute("UPDATE admission_fee_activation_ledger SET status='COMPLETED',last_error=NULL,completed_at=CURRENT_TIMESTAMP(3),updated_at=CURRENT_TIMESTAMP(3) WHERE application_id=? AND status='PENDING'",[p.applicationId]);if(Number((result as any).affectedRows)!==1)throw new Error('Admission activation could not be marked as completed.');await audit(conn,p.activatedBy,'ADMISSION_FEE_ACTIVATION_COMPLETED',p.applicationId,{studentId:p.studentId,programmeId:p.programmeId,session:p.session,level:p.level,generatedCount:obligations.generatedCount,skippedCount:obligations.skippedCount,totalAmount:obligations.totalAmount},p.ipAddress,'ADMISSION_FEE_ACTIVATION');});
  return{applicationId:p.applicationId,studentId:p.studentId,status:'COMPLETED',alreadyCompleted:false,obligations};
 }finally{if(locked)await lockConn.execute('SELECT RELEASE_LOCK(?)',[lockName]).catch(()=>{});lockConn.release();}
}
export async function listMysqlRetryableAdmissionFeeActivations(limit=50){
 const safe=Math.min(Math.max(Number.isFinite(limit)?Math.trunc(limit):50,1),200),conn=await getConnection();try{const [rows]=await conn.execute("SELECT application_id AS applicationId,student_id AS studentId,programme_id AS programmeId,academic_session AS academicSession,level,status,attempts,last_error AS lastError,activated_at AS activatedAt FROM admission_fee_activation_ledger WHERE status IN ('PENDING','FAILED') ORDER BY created_at ASC LIMIT ?",[safe]);return(rows as Row[]).map(r=>({...r,attempts:Number(r.attempts),activatedAt:r.activated_at instanceof Date?r.activated_at.toISOString():String(r.activatedAt??'')}));}finally{conn.release();}
}


export async function createMysqlPaystackAttempt(p:{reference:string;idempotencyKey:string;studentId:string;obligationId:string;email:string;amount:number;mode:'test'|'live';authorizationUrl:string|null;accessCode:string|null}){
 if(!p.reference||!p.idempotencyKey||!p.studentId||!p.obligationId||!p.email||!Number.isFinite(p.amount)||p.amount<=0)throw new Error('A valid Paystack payment attempt is required.');
 return tx(async c=>{
  const [existingRows]=await c.execute("SELECT id,provider_reference,idempotency_key,student_id,obligation_id,amount,email,payment_mode,status,authorization_url,access_code FROM payment_provider_attempts WHERE provider='PAYSTACK' AND idempotency_key=? FOR UPDATE",[p.idempotencyKey]);
  const existing=(existingRows as Row[])[0];
  if(existing){
   const same=existing.student_id===p.studentId&&existing.obligation_id===p.obligationId&&moneyValue(existing.amount)===p.amount&&existing.email===p.email&&existing.payment_mode===p.mode;
   if(!same)throw Object.assign(new Error('This Paystack idempotency key was already used for a different payment request.'),{statusCode:409});
   if(existing.status!=='PENDING')throw Object.assign(new Error('This Paystack payment attempt is no longer pending.'),{statusCode:409});
   return {id:existing.id,reference:existing.provider_reference,amount:moneyValue(existing.amount),mode:existing.payment_mode,authorizationUrl:existing.authorization_url,accessCode:existing.access_code,reused:true};
  }
  const [obRows]=await c.execute('SELECT id,student_id,balance FROM student_fee_obligations WHERE id=? AND student_id=? AND balance>0 FOR UPDATE',[p.obligationId,p.studentId]);
  const obligation=(obRows as Row[])[0];
  if(!obligation)throw Object.assign(new Error('The selected fee obligation is not outstanding or does not belong to this student.'),{statusCode:409});
  const balance=moneyValue(obligation.balance);
  if(balance!==p.amount)throw Object.assign(new Error('The fee balance changed. Refresh the Student Portal before starting checkout.'),{statusCode:409});
  const id=crypto.randomUUID();
  await c.execute("INSERT INTO payment_provider_attempts (id,provider,provider_reference,idempotency_key,student_id,obligation_id,amount,currency,email,payment_mode,status,authorization_url,access_code,created_at) VALUES (?,'PAYSTACK',?,?,?,?,?,'NGN',?,?,'PENDING',?,?,CURRENT_TIMESTAMP(3))",[id,p.reference,p.idempotencyKey,p.studentId,p.obligationId,p.amount,p.email,p.mode,p.authorizationUrl,p.accessCode]);
  await audit(c,'system:paystack','PAYSTACK_ATTEMPT_INITIALIZED',id,{reference:p.reference,studentId:p.studentId,obligationId:p.obligationId,amount:p.amount,currency:'NGN',mode:p.mode},null,'PAYMENT_PROVIDER_ATTEMPT');
  return {id,reference:p.reference,amount:p.amount,mode:p.mode,authorizationUrl:p.authorizationUrl,accessCode:p.accessCode,reused:false};
 });
}

export async function getMysqlPaystackAttempt(reference:string){
 const c=await getConnection();try{const [rows]=await c.execute("SELECT id,provider_reference,idempotency_key,student_id,obligation_id,amount,currency,email,payment_mode,status,provider_transaction_id,payment_id,verified_at,authorization_url,access_code FROM payment_provider_attempts WHERE provider='PAYSTACK' AND provider_reference=?",[reference]);return (rows as Row[])[0]||null;}finally{c.release();}
}

export async function settleMysqlPaystackAttempt(p:{reference:string;studentId:string;providerTransactionId:number;verifiedAt:Date}){
 return tx(async c=>{
  const [attemptRows]=await c.execute("SELECT * FROM payment_provider_attempts WHERE provider='PAYSTACK' AND provider_reference=? FOR UPDATE",[p.reference]);
  const attempt=(attemptRows as Row[])[0];
  if(!attempt)throw Object.assign(new Error('No matching Paystack payment attempt was found.'),{statusCode:404});
  if(attempt.student_id!==p.studentId)throw Object.assign(new Error('This Paystack attempt does not belong to the authenticated student.'),{statusCode:403});
  if(attempt.status==='VERIFIED'){
   const [paymentRows]=await c.execute('SELECT id,receipt_number,student_id,amount,method,recorded_by,recorded_at FROM student_payments WHERE id=?',[attempt.payment_id]);
   const payment=(paymentRows as Row[])[0];if(!payment)throw new Error('Verified Paystack attempt has no linked payment record.');
   const [allocRows]=await c.execute('SELECT obligation_id,fee_catalog_item_id,fee_name_snapshot,fee_category_snapshot,amount_allocated FROM student_payment_allocations WHERE payment_id=? ORDER BY id',[payment.id]);
   return {alreadyProcessed:true,payment:paymentResponse(payment,allocRows as Row[])};
  }
  if(attempt.status!=='PENDING')throw Object.assign(new Error('This Paystack payment attempt is not eligible for settlement.'),{statusCode:409});
  if(!Number.isSafeInteger(p.providerTransactionId)||p.providerTransactionId<=0)throw new Error('Paystack transaction ID is invalid.');
  const [obRows]=await c.execute('SELECT id,student_id,fee_catalog_item_id,fee_name_snapshot,fee_category_snapshot,amount_due,amount_paid,balance,status,session,source FROM student_fee_obligations WHERE id=? AND student_id=? FOR UPDATE',[attempt.obligation_id,p.studentId]);
  const obligation=(obRows as Row[])[0];
  if(!obligation)throw new Error('The fee obligation could not be reconciled.');
  const amount=moneyValue(attempt.amount),balance=moneyValue(obligation.balance);
  if(balance!==amount)throw Object.assign(new Error('The outstanding fee balance changed after checkout. Manual reconciliation is required.'),{statusCode:409});
  const paymentId=crypto.randomUUID(),receipt=receiptNumber(),idempotencyKey='PAYSTACK:'+attempt.provider_reference;
  await c.execute("INSERT INTO student_payments (id,receipt_number,idempotency_key,student_id,amount,method,recorded_by,recorded_at,notes,session,allocation_category,fee_catalog_item_id) VALUES (?,?,?,?,?,'PAYSTACK','system:paystack',?,?,?,NULL,?)",[paymentId,receipt,idempotencyKey,p.studentId,amount,p.verifiedAt,'Paystack reference '+attempt.provider_reference,obligation.session,obligation.fee_catalog_item_id]);
  const paid=Math.round((moneyValue(obligation.amount_paid)+amount)*100)/100;
  await c.execute("UPDATE student_fee_obligations SET amount_paid=?,balance=0,status='PAID' WHERE id=? AND student_id=?",[paid,obligation.id,p.studentId]);
  if(String(obligation.source)==='DOCUMENT_REQUEST')await c.execute("UPDATE student_document_requests SET status='ISSUED',issued_at=CURRENT_TIMESTAMP(3) WHERE fee_obligation_id=? AND status IN ('PENDING_PAYMENT','PAID')",[obligation.id]);
  await c.execute('INSERT INTO student_payment_allocations (id,payment_id,obligation_id,fee_catalog_item_id,fee_name_snapshot,fee_category_snapshot,amount_allocated) VALUES (?,?,?,?,?,?,?)',[crypto.randomUUID(),paymentId,obligation.id,obligation.fee_catalog_item_id,obligation.fee_name_snapshot,obligation.fee_category_snapshot,amount]);
  await c.execute("UPDATE payment_provider_attempts SET status='VERIFIED',provider_transaction_id=?,payment_id=?,verified_at=? WHERE id=? AND status='PENDING'",[p.providerTransactionId,paymentId,p.verifiedAt,attempt.id]);
  await audit(c,'system:paystack','PAYSTACK_PAYMENT_SETTLED',paymentId,{reference:p.reference,providerTransactionId:p.providerTransactionId,studentId:p.studentId,obligationId:obligation.id,amount,currency:'NGN',receiptNumber:receipt},null,'STUDENT_PAYMENT');
  const payment={id:paymentId,receipt_number:receipt,student_id:p.studentId,amount,method:'PAYSTACK',recorded_by:'system:paystack',recorded_at:p.verifiedAt};
  return {alreadyProcessed:false,payment:paymentResponse(payment,[{obligation_id:obligation.id,fee_catalog_item_id:obligation.fee_catalog_item_id,fee_name_snapshot:obligation.fee_name_snapshot,fee_category_snapshot:obligation.fee_category_snapshot,amount_allocated:amount}])};
 });
}


export async function updateMysqlPaystackAttemptCheckout(reference:string,authorizationUrl:string,accessCode:string|null){
 if(!authorizationUrl||!/^https:\/\//i.test(authorizationUrl))throw new Error('A valid HTTPS Paystack authorization URL is required.');
 return tx(async c=>{
  const [rows]=await c.execute("SELECT id,status,authorization_url FROM payment_provider_attempts WHERE provider='PAYSTACK' AND provider_reference=? FOR UPDATE",[reference]);
  const row=(rows as Row[])[0];if(!row)throw new Error('Paystack attempt was not found.');
  if(row.status!=='PENDING')throw new Error('Only pending Paystack attempts can receive checkout details.');
  if(row.authorization_url&&row.authorization_url!==authorizationUrl)throw new Error('Paystack checkout details cannot be replaced.');
  await c.execute('UPDATE payment_provider_attempts SET authorization_url=?,access_code=? WHERE id=?',[authorizationUrl,accessCode,row.id]);
  return true;
 });
}

export async function closeMysqlPaystackAttempt(reference:string,status:'FAILED'|'ABANDONED'){
 return tx(async c=>{
  const [rows]=await c.execute("SELECT id,status FROM payment_provider_attempts WHERE provider='PAYSTACK' AND provider_reference=? FOR UPDATE",[reference]);
  const row=(rows as Row[])[0];if(!row)return false;
  if(row.status==='VERIFIED')return false;
  if(row.status!=='PENDING')return true;
  await c.execute('UPDATE payment_provider_attempts SET status=? WHERE id=?',[status,row.id]);
  await audit(c,'system:paystack','PAYSTACK_ATTEMPT_'+status,row.id,{reference},null,'PAYMENT_PROVIDER_ATTEMPT');
  return true;
 });
}


export async function createMysqlDocumentFeeObligation(p:{
 studentId:string;programmeId:string;session:string;level:string;documentType:'TRANSCRIPT'|'FINAL_CERTIFICATE';
 feeCode:string;createdBy:string;ipAddress:string|null;
}){
 if(!p.studentId||!p.programmeId||!p.session||!p.level||!p.createdBy)throw new Error('Student, programme, session, level and requesting actor are required for a document fee request.');
 if(p.documentType!=='TRANSCRIPT'&&p.documentType!=='FINAL_CERTIFICATE')throw new Error('Invalid document request type.');
 try {
  return await tx(async c=>{
  if(p.documentType==='FINAL_CERTIFICATE'){
   const [priorRows]=await c.execute("SELECT id,document_id,status FROM student_document_requests WHERE student_id=? AND document_type='FINAL_CERTIFICATE' LIMIT 1 FOR UPDATE",[p.studentId]);
   if((priorRows as Row[]).length)throw Object.assign(new Error('A final-certificate request already exists for this student.'),{statusCode:409});
  }else{
   const [pendingRows]=await c.execute("SELECT r.id,r.document_id,r.student_id,r.document_type,r.fee_catalog_item_id,r.fee_obligation_id,r.amount_snapshot,r.status,r.created_by,r.created_at,o.amount_paid,o.balance,o.status AS obligation_status,c.name AS fee_name,c.fee_code FROM student_document_requests r INNER JOIN student_fee_obligations o ON o.id=r.fee_obligation_id INNER JOIN fee_catalog c ON c.id=r.fee_catalog_item_id WHERE r.student_id=? AND r.document_type='TRANSCRIPT' AND r.status IN ('PENDING_PAYMENT','PAID') ORDER BY r.created_at DESC LIMIT 1 FOR UPDATE",[p.studentId]);
   const pending=(pendingRows as Row[])[0];
   if(pending)return {requestId:String(pending.id),documentId:String(pending.document_id),obligationId:String(pending.fee_obligation_id),feeCatalogItemId:String(pending.fee_catalog_item_id),feeName:String(pending.fee_name),feeCode:String(pending.fee_code),amount:moneyValue(pending.amount_snapshot),amountPaid:moneyValue(pending.amount_paid),balance:moneyValue(pending.balance),status:String(pending.status),reused:true};
  }
  const [catalogRows]=await c.execute('SELECT id,name,amount,category,is_active,fee_code FROM fee_catalog WHERE fee_code=? FOR SHARE',[p.feeCode]);
  const catalog=(catalogRows as Row[])[0];
  if(!catalog||!catalog.is_active)throw Object.assign(new Error('The designated document fee is missing or inactive in the Bursary Fee Catalog.'),{statusCode:409});
  if(String(catalog.category)!=='COMPULSORY')throw Object.assign(new Error('Document processing fees must be configured as compulsory in the Bursary Fee Catalog.'),{statusCode:409});
  const amount=moneyValue(catalog.amount);
  if(amount<=0)throw new Error('The designated document fee amount is invalid.');
  const requestId=crypto.randomUUID(),documentId='doc-'+requestId,obligationId=crypto.randomUUID(),syntheticSession='DOC-'+requestId;
  await c.execute("INSERT INTO student_fee_obligations (id,student_id,programme_id,session,level,fee_catalog_item_id,fee_name_snapshot,fee_category_snapshot,fee_type_snapshot,allocation_priority_snapshot,amount_due,amount_paid,balance,status,due_date,source,generated_at) VALUES (?,?,?,?,?,?,?,?, 'PER_SESSION',0,?,0,?,'UNPAID',NULL,'DOCUMENT_REQUEST',CURRENT_TIMESTAMP(3))",[obligationId,p.studentId,p.programmeId,syntheticSession,p.level,catalog.id,catalog.name,'COMPULSORY',amount,amount]);
  await c.execute("INSERT INTO student_document_requests (id,document_id,student_id,document_type,fee_catalog_item_id,fee_obligation_id,amount_snapshot,status,created_by,created_at) VALUES (?,?,?,?,?,?,?,'PENDING_PAYMENT',?,CURRENT_TIMESTAMP(3))",[requestId,documentId,p.studentId,p.documentType,catalog.id,obligationId,amount,p.createdBy]);
  await audit(c,p.createdBy,'DOCUMENT_FEE_REQUEST_CREATED',requestId,{documentId,studentId:p.studentId,documentType:p.documentType,feeCode:p.feeCode,feeCatalogItemId:catalog.id,feeObligationId:obligationId,amount},p.ipAddress,'STUDENT_DOCUMENT_REQUEST');
  return {requestId,documentId,obligationId,feeCatalogItemId:String(catalog.id),feeName:String(catalog.name),feeCode:String(catalog.fee_code),amount,amountPaid:0,balance:amount,status:'PENDING_PAYMENT',reused:false};
  });
 } catch(error:any) {
  if(error?.code==='ER_DUP_ENTRY'&&p.documentType==='TRANSCRIPT'){
   const pending=(await getMysqlDocumentRequests(p.studentId,'TRANSCRIPT')).find(row=>['PENDING_PAYMENT','PAID'].includes(String(row.request_status)));
   if(pending)return {requestId:String(pending.request_id),documentId:String(pending.document_id),obligationId:String(pending.fee_obligation_id),feeCatalogItemId:String(pending.fee_catalog_item_id),feeName:String(pending.fee_name),feeCode:String(pending.fee_code),amount:moneyValue(pending.amount_snapshot),amountPaid:moneyValue(pending.amount_paid),balance:moneyValue(pending.balance),status:String(pending.request_status),reused:true};
  }
  if(error?.code==='ER_DUP_ENTRY'&&p.documentType==='FINAL_CERTIFICATE')throw Object.assign(new Error('A final-certificate request already exists for this student.'),{statusCode:409});
  throw error;
 }
}

export async function getMysqlDocumentRequests(studentId:string,documentType?:'TRANSCRIPT'|'FINAL_CERTIFICATE'|'STATEMENT_OF_RESULT'):Promise<Row[]>{
 const c=await getConnection();try{
  const [rows]=await c.execute("SELECT r.id AS request_id,r.document_id,r.student_id,r.document_type,r.fee_catalog_item_id,r.fee_obligation_id,r.amount_snapshot,r.status AS request_status,r.created_by,r.created_at,r.issued_at,o.amount_due,o.amount_paid,o.balance,o.status AS obligation_status,c.name AS fee_name,c.fee_code FROM student_document_requests r INNER JOIN student_fee_obligations o ON o.id=r.fee_obligation_id INNER JOIN fee_catalog c ON c.id=r.fee_catalog_item_id WHERE r.student_id=? AND (? IS NULL OR r.document_type=?) ORDER BY r.created_at DESC",[studentId,documentType??null,documentType??null]);
  return (rows as Row[]).map(row=>({...row,amount_snapshot:moneyValue(row.amount_snapshot),amount_due:moneyValue(row.amount_due),amount_paid:moneyValue(row.amount_paid),balance:moneyValue(row.balance)}));
 }finally{c.release();}
}

export async function getMysqlDocumentRequestByDocumentId(documentId:string):Promise<Row|null>{
 const c=await getConnection();try{
  const [rows]=await c.execute("SELECT r.id AS request_id,r.document_id,r.student_id,r.document_type,r.fee_catalog_item_id,r.fee_obligation_id,r.amount_snapshot,r.status AS request_status,r.created_by,r.created_at,r.issued_at,o.amount_due,o.amount_paid,o.balance,o.status AS obligation_status,c.name AS fee_name,c.fee_code FROM student_document_requests r INNER JOIN student_fee_obligations o ON o.id=r.fee_obligation_id INNER JOIN fee_catalog c ON c.id=r.fee_catalog_item_id WHERE r.document_id=?",[documentId]);
  const row=(rows as Row[])[0];return row?{...row,amount_snapshot:moneyValue(row.amount_snapshot),amount_due:moneyValue(row.amount_due),amount_paid:moneyValue(row.amount_paid),balance:moneyValue(row.balance)}:null;
 }finally{c.release();}
}

export async function markMysqlDocumentRequestIssued(documentId:string,actor:string,ipAddress:string|null){
 return tx(async c=>{
  const [rows]=await c.execute("SELECT r.id,r.status,o.balance,o.amount_due,o.amount_paid FROM student_document_requests r INNER JOIN student_fee_obligations o ON o.id=r.fee_obligation_id WHERE r.document_id=? FOR UPDATE",[documentId]);
  const row=(rows as Row[])[0];if(!row)throw Object.assign(new Error('Document fee request was not found.'),{statusCode:404});
  if(row.status==='ISSUED')return {issued:true,alreadyIssued:true};
  if(moneyValue(row.balance)>0||moneyValue(row.amount_paid)+0.001<moneyValue(row.amount_due))throw Object.assign(new Error('The document fee has not been fully settled.'),{statusCode:409});
  await c.execute("UPDATE student_document_requests SET status='ISSUED',issued_at=CURRENT_TIMESTAMP(3) WHERE id=?",[row.id]);
  await audit(c,actor,'DOCUMENT_REQUEST_ISSUED',String(row.id),{documentId},ipAddress,'STUDENT_DOCUMENT_REQUEST');
  return {issued:true,alreadyIssued:false};
 });
}


export async function listMysqlFeeDesignations() {
  return tx(async (c) => {
    const [rows]: any = await c.execute(
      `SELECT code, display_name AS displayName, description,
              workflow_type AS workflowType, is_active AS isActive,
              is_system AS isSystem, amount,
              created_at AS createdAt, updated_at AS updatedAt
       FROM fee_designation_registry
       ORDER BY is_system DESC, display_name ASC`
    );
    return rows;
  });
}


export async function createMysqlFeeDesignation(
  actor: string,
  code: string,
  displayName: string,
  description: string,
  ipAddress: string | null = null
) {
  return tx(async (c) => {
    const [existingRows]: any = await c.execute(
      'SELECT code FROM fee_designation_registry WHERE code = ? FOR UPDATE',
      [code]
    );

    if (existingRows.length > 0) {
      const error: any = new Error('A fee designation with this code already exists.');
      error.statusCode = 409;
      throw error;
    }

    try {
      await c.execute(
        `INSERT INTO fee_designation_registry
          (code, display_name, description, workflow_type, is_active, is_system, amount, created_at, updated_at)
         VALUES (?, ?, ?, NULL, TRUE, FALSE, NULL, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))`,
        [code, displayName, description]
      );
    } catch (e: any) {
      if (e?.code === 'ER_DUP_ENTRY') {
        const error: any = new Error('A fee designation with this code already exists.');
        error.statusCode = 409;
        throw error;
      }
      throw e;
    }

    await audit(
      c,
      actor,
      'FEE_DESIGNATION_CREATED',
      code,
      { code, displayName, description },
      ipAddress,
      'FEE_DESIGNATION'
    );

    const [createdRows]: any = await c.execute(
      `SELECT code, display_name AS displayName, description,
              workflow_type AS workflowType, is_active AS isActive,
              is_system AS isSystem, amount,
              created_at AS createdAt, updated_at AS updatedAt
       FROM fee_designation_registry
       WHERE code = ?`,
      [code]
    );

    if (!createdRows[0]) {
      throw new Error('Created fee designation could not be read back.');
    }

    return createdRows[0];
  });
}
export async function updateMysqlFeeDesignation(
  actor: string,
  code: string,
  displayName: string,
  description: string,
  ipAddress?: string
) {
  return tx(async (c) => {
    const [existingRows]: any = await c.execute(
      'SELECT code, display_name, description FROM fee_designation_registry WHERE code = ? FOR UPDATE',
      [code]
    );
    const existing = existingRows[0];

    if (!existing) {
      const error: any = new Error('Fee designation was not found.');
      error.statusCode = 404;
      throw error;
    }

    await c.execute(
      `UPDATE fee_designation_registry
       SET display_name = ?, description = ?
       WHERE code = ?`,
      [displayName, description, code]
    );

    await audit(
      c, actor, 'FEE_DESIGNATION_UPDATED', code,
      {
        previousDisplayName: existing.display_name,
        previousDescription: existing.description,
        displayName,
        description
      },
      ipAddress ?? null,
      'FEE_DESIGNATION'
    );

    return { code, displayName, description };
  });
}

export async function setMysqlFeeDesignationActive(
  actor: string,
  code: string,
  active: boolean,
  ipAddress?: string
) {
  return tx(async (c) => {
    const [rows]: any = await c.execute(
      'SELECT code, is_active AS isActive FROM fee_designation_registry WHERE code = ? FOR UPDATE',
      [code]
    );
    const existing = rows[0];

    if (!existing) {
      const error: any = new Error('Fee designation was not found.');
      error.statusCode = 404;
      throw error;
    }

    await c.execute(
      'UPDATE fee_designation_registry SET is_active = ? WHERE code = ?',
      [active ? 1 : 0, code]
    );

    await audit(
      c, actor,
      active ? 'FEE_DESIGNATION_ACTIVATED' : 'FEE_DESIGNATION_DEACTIVATED',
      code,
      { previousActive: Boolean(existing.isActive), active },
      ipAddress ?? null,
      'FEE_DESIGNATION'
    );

    return { code, isActive: active };
  });
}

export async function deleteMysqlFeeDesignation(
  actor: string,
  code: string,
  ipAddress?: string
) {
  return tx(async (c) => {
    const [rows]: any = await c.execute(
      'SELECT code, is_system AS isSystem FROM fee_designation_registry WHERE code = ? FOR UPDATE',
      [code]
    );
    const existing = rows[0];

    if (!existing) {
      const error: any = new Error('Fee designation was not found.');
      error.statusCode = 404;
      throw error;
    }

    if (Number(existing.isSystem) === 1) {
      const error: any = new Error('Built-in fee designations cannot be deleted.');
      error.statusCode = 409;
      throw error;
    }

    const [usageRows]: any = await c.execute(
      'SELECT COUNT(*) AS usageCount FROM fee_catalog WHERE fee_code = ?',
      [code]
    );

    if (Number(usageRows[0]?.usageCount ?? 0) > 0) {
      await c.execute(
        'UPDATE fee_designation_registry SET is_active = 0, updated_at = CURRENT_TIMESTAMP WHERE code = ?',
        [code]
      );

      await audit(
        c, actor, 'FEE_DESIGNATION_ARCHIVED', code,
        { code, reason: 'Referenced by fee catalogue items' },
        ipAddress ?? null,
        'FEE_DESIGNATION'
      );

      return { code, deleted: false, archived: true };
    }

    await c.execute(
      'DELETE FROM fee_designation_registry WHERE code = ?',
      [code]
    );

    await audit(
      c, actor, 'FEE_DESIGNATION_DELETED', code,
      { code },
      ipAddress ?? null,
      'FEE_DESIGNATION'
    );

    return { code, deleted: true };
  });
}


export async function updateMysqlFeeDesignationAmount(
  actor: string,
  codeInput: string,
  amount: number,
  ipAddress: string | null = null
) {
  if (!Number.isFinite(amount) || amount <= 0 || Math.round(amount * 100) !== amount * 100) {
    throw new Error('Fee designation amount must be positive and have no more than two decimal places.');
  }
  const code = String(codeInput || '').trim();
  if (!code || code.length > 100) throw new Error('Invalid fee designation code.');

  return tx(async c => {
    const [rows]: any = await c.execute(
      'SELECT code, amount FROM fee_designation_registry WHERE code = ? FOR UPDATE',
      [code]
    );
    const row = rows[0];
    if (!row) throw new Error('Fee designation was not found.');

    const previousAmount = row.amount == null ? null : Number(row.amount);

    await c.execute(
      'UPDATE fee_designation_registry SET amount = ?, updated_at = CURRENT_TIMESTAMP(3) WHERE code = ?',
      [amount, code]
    );

    await audit(
      c,
      actor,
      'FEE_DESIGNATION_AMOUNT_UPDATED',
      code,
      { previousAmount, newAmount: amount },
      ipAddress,
      'FEE_DESIGNATION'
    );

    const [updatedRows]: any = await c.execute(
      `SELECT code, display_name AS displayName, description,
              workflow_type AS workflowType, is_active AS isActive,
              is_system AS isSystem, amount,
              created_at AS createdAt, updated_at AS updatedAt
       FROM fee_designation_registry WHERE code = ?`,
      [code]
    );
    if (!updatedRows[0]) throw new Error('Updated fee designation could not be read back.');
    return updatedRows[0];
  });
}
