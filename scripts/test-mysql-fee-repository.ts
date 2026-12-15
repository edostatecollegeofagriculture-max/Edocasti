import assert from 'node:assert/strict';
import mysql from 'mysql2/promise';import fs from 'node:fs';import path from 'node:path';
assert.equal(process.env.NODE_ENV,'test');const raw=process.env.MYSQL_TEST_URL||'';assert.ok(raw);const url=new URL(raw);assert.ok(['127.0.0.1','localhost','::1'].includes(url.hostname));assert.equal(url.pathname,'/edocasti_test');
const opts={host:url.hostname,port:url.port?Number(url.port):3306,user:decodeURIComponent(url.username),password:decodeURIComponent(url.password),multipleStatements:true};const admin=await mysql.createConnection({...opts,database:'edocasti_test'});let made=false;
try{const [x]=await admin.execute("SELECT SCHEMA_NAME FROM INFORMATION_SCHEMA.SCHEMATA WHERE SCHEMA_NAME='edocasti_fee_repo_test'");assert.equal((x as any[]).length,0);await admin.query('CREATE DATABASE edocasti_fee_repo_test CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');made=true;const setup=await mysql.createConnection({...opts,database:'edocasti_fee_repo_test'});try{await setup.query(fs.readFileSync(path.resolve('database/mysql/002_fee_management_schema.sql'),'utf8'));}finally{await setup.end();}
process.env.DATABASE_URL=raw.replace('/edocasti_test','/edocasti_fee_repo_test');process.env.EDOCASTI_EXPECTED_DATABASE_NAME='edocasti_fee_repo_test';process.env.EDOCASTI_EXPECTED_DATABASE_HOST=url.hostname;process.env.MYSQL_SSL='false';const r=await import('../server/services/mysqlFeeRepository');
const item=await r.createMysqlFeeCatalogItem({actorUserId:'test-bursar',name:'Transcript processing',amount:12500,feeType:'ONE_TIME',category:'COMPULSORY',description:'test fee',feeCode:'TRANSCRIPT_PROCESSING_FEE',ipAddress:'127.0.0.1'});assert.equal(item.feeCode,'TRANSCRIPT_PROCESSING_FEE');assert.equal(item.amount,12500);assert.equal((await r.listMysqlFeeCatalogItems()).length,1);
await assert.rejects(()=>r.createMysqlFeeCatalogItem({actorUserId:'test-bursar',name:'Duplicate',amount:100,feeType:'ONE_TIME',category:'COMPULSORY',description:'',feeCode:'TRANSCRIPT_PROCESSING_FEE',ipAddress:null}),(e:any)=>e.statusCode===409);
const updated=await r.updateMysqlFeeCatalogItem('test-bursar',item.id,{amount:13500},null);assert.equal(updated.amount,13500);await assert.rejects(()=>r.updateMysqlFeeCatalogItem('test-bursar',item.id,{feeCode:null},null),/cannot be changed/);
const resolved=await r.resolveMysqlDesignatedDocumentFee('TRANSCRIPT_PROCESSING_FEE','Transcript fee',(code,status,message)=>Object.assign(new Error(message),{code,status}));assert.equal(resolved.amount,13500);assert.deepEqual(await r.deleteMysqlFeeCatalogItem(item.id,'test-bursar',null),{id:item.id,deleted:true,deactivated:false});
const scheduleFee=await r.createMysqlFeeCatalogItem({actorUserId:'test-bursar',name:'Laboratory materials',amount:2500,feeType:'PER_SESSION',category:'OPTIONAL',description:'',feeCode:null,ipAddress:null});
const schedule=await r.createMysqlProgramFeeSchedule({programmeId:'programme-1',session:'2026/2027',level:'ND I',actorUserId:'test-bursar',ipAddress:null});
await assert.rejects(()=>r.createMysqlProgramFeeSchedule({programmeId:'programme-1',session:'2026/2027',level:'ND I',actorUserId:'test-bursar',ipAddress:null}),(e:any)=>e.statusCode===409);
const scheduleItem=await r.addMysqlFeeScheduleItem({scheduleId:schedule.id,feeCatalogItemId:scheduleFee.id,amountOverride:null,allocationPriority:10,actorUserId:'test-bursar',ipAddress:null});
assert.equal(scheduleItem.effectiveAmount,2500);
assert.equal((await r.getMysqlProgramFeeSchedule(schedule.id)).items.length,1);
assert.equal((await r.listMysqlProgramFeeSchedules()).length,1);
assert.deepEqual(await r.publishMysqlProgramFeeSchedule(schedule.id,'test-bursar',null),{id:schedule.id,status:'PUBLISHED'});
await assert.rejects(()=>r.updateMysqlFeeScheduleItem({scheduleId:schedule.id,itemId:scheduleItem.id,amountOverride:2000,actorUserId:'test-bursar',ipAddress:null}),/Published schedules cannot be edited/);
await r.unpublishMysqlProgramFeeSchedule(schedule.id,'test-bursar',null);
const changed=await r.updateMysqlFeeScheduleItem({scheduleId:schedule.id,itemId:scheduleItem.id,amountOverride:2000,allocationPriority:5,actorUserId:'test-bursar',ipAddress:null});
assert.equal(changed.effectiveAmount,2000);
const clone=await r.cloneMysqlProgramFeeSchedule({sourceScheduleId:schedule.id,programmeId:'',session:'',level:'',actorUserId:'test-bursar',ipAddress:null});
assert.equal((await r.getMysqlProgramFeeSchedule(clone.id)).items.length,1);
await assert.rejects(()=>r.setMysqlFeeScheduleActive(clone.id,true,'test-bursar',null),(e:any)=>e.statusCode===409);
await r.setMysqlFeeScheduleActive(schedule.id,false,'test-bursar',null);
await r.setMysqlFeeScheduleActive(clone.id,true,'test-bursar',null);
await r.deleteMysqlFeeCatalogItem(scheduleFee.id,'test-bursar',null).then(result=>assert.equal(result.deactivated,true));

const [a]=await admin.execute('SELECT COUNT(*) AS n FROM edocasti_fee_repo_test.fee_audit_logs');assert.ok(Number((a as any[])[0].n) >= 10);await r.closeMysqlFeeRepository();
}finally{if(made)await admin.query('DROP DATABASE edocasti_fee_repo_test');await admin.end();}
process.stdout.write('MySQL fee catalogue repository transaction and audit tests passed.\\n');
