import assert from 'node:assert/strict';
import mysql from 'mysql2/promise';import fs from 'node:fs';import path from 'node:path';
assert.equal(process.env.NODE_ENV,'test');const raw=process.env.MYSQL_TEST_URL||'';assert.ok(raw);const url=new URL(raw);assert.ok(['127.0.0.1','localhost','::1'].includes(url.hostname));assert.equal(url.pathname,'/edocasti_test');
const opts={host:url.hostname,port:url.port?Number(url.port):3306,user:decodeURIComponent(url.username),password:decodeURIComponent(url.password),multipleStatements:true};const admin=await mysql.createConnection({...opts,database:'edocasti_test'});let made=false;
try{const [x]=await admin.execute("SELECT SCHEMA_NAME FROM INFORMATION_SCHEMA.SCHEMATA WHERE SCHEMA_NAME='edocasti_fee_repo_test'");assert.equal((x as any[]).length,0);await admin.query('CREATE DATABASE edocasti_fee_repo_test CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');made=true;const setup=await mysql.createConnection({...opts,database:'edocasti_fee_repo_test'});try{await setup.query(fs.readFileSync(path.resolve('database/mysql/002_fee_management_schema.sql'),'utf8'));await setup.query(fs.readFileSync(path.resolve('database/mysql/003_paystack_provider_attempts.sql'),'utf8'));await setup.query(fs.readFileSync(path.resolve('database/mysql/004_document_fee_requests.sql'),'utf8'));}finally{await setup.end();}
process.env.DATABASE_URL=raw.replace('/edocasti_test','/edocasti_fee_repo_test');process.env.EDOCASTI_EXPECTED_DATABASE_NAME='edocasti_fee_repo_test';process.env.EDOCASTI_EXPECTED_DATABASE_HOST=url.hostname;process.env.MYSQL_SSL='false';const r=await import('../server/services/mysqlFeeRepository');
const item=await r.createMysqlFeeCatalogItem({actorUserId:'test-bursar',name:'Transcript processing',amount:12500,feeType:'ONE_TIME',category:'COMPULSORY',description:'test fee',feeCode:'TRANSCRIPT_PROCESSING_FEE',ipAddress:'127.0.0.1'});assert.equal(item.feeCode,'TRANSCRIPT_PROCESSING_FEE');assert.equal(item.amount,12500);assert.equal((await r.listMysqlFeeCatalogItems()).length,1);
await assert.rejects(()=>r.createMysqlFeeCatalogItem({actorUserId:'test-bursar',name:'Duplicate',amount:100,feeType:'ONE_TIME',category:'COMPULSORY',description:'',feeCode:'TRANSCRIPT_PROCESSING_FEE',ipAddress:null}),(e:any)=>e.statusCode===409);
const updated=await r.updateMysqlFeeCatalogItem('test-bursar',item.id,{amount:13500},null);assert.equal(updated.amount,13500);
await assert.rejects(()=>r.updateMysqlFeeCatalogItem('test-bursar',item.id,{amount:-1},null),/positive/);
await assert.rejects(()=>r.updateMysqlFeeCatalogItem('test-bursar',item.id,{feeType:'ONLINE'},null),/Invalid fee type/);
await assert.rejects(()=>r.updateMysqlFeeCatalogItem('test-bursar',item.id,{isActive:'false'},null),/Active status must be true or false/);
await assert.rejects(()=>r.updateMysqlFeeCatalogItem('test-bursar',item.id,{description:'x'.repeat(5001)},null),/5000 characters/);await assert.rejects(()=>r.updateMysqlFeeCatalogItem('test-bursar',item.id,{feeCode:null},null),/cannot be changed/);
const resolved=await r.resolveMysqlDesignatedDocumentFee('TRANSCRIPT_PROCESSING_FEE','Transcript fee',(code,status,message)=>Object.assign(new Error(message),{code,status}));assert.equal(resolved.amount,13500);assert.deepEqual(await r.deleteMysqlFeeCatalogItem(item.id,'test-bursar',null),{id:item.id,deleted:true,deactivated:false});
const scheduleFee=await r.createMysqlFeeCatalogItem({actorUserId:'test-bursar',name:'Laboratory materials',amount:2500,feeType:'PER_SESSION',category:'OPTIONAL',description:'',feeCode:null,ipAddress:null});
const schedule=await r.createMysqlProgramFeeSchedule({programmeId:'programme-1',session:'2026/2027',level:'ND I',actorUserId:'test-bursar',ipAddress:null});
await assert.rejects(()=>r.createMysqlProgramFeeSchedule({programmeId:'programme-1',session:'2026/2027',level:'ND I',actorUserId:'test-bursar',ipAddress:null}),(e:any)=>e.statusCode===409);
const scheduleItem=await r.addMysqlFeeScheduleItem({scheduleId:schedule.id,feeCatalogItemId:scheduleFee.id,amountOverride:null,allocationPriority:10,actorUserId:'test-bursar',ipAddress:null});
assert.equal(scheduleItem.effectiveAmount,2500);
assert.equal((await r.getMysqlProgramFeeSchedule(schedule.id)).items.length,1);
assert.equal((await r.listMysqlProgramFeeSchedules()).length,1);
assert.deepEqual(await r.publishMysqlProgramFeeSchedule(schedule.id,'test-bursar',null),{id:schedule.id,status:'PUBLISHED'});
await assert.rejects(()=>r.generateMysqlStudentFeeObligations('student-missing-acceptance','programme-1','2026/2027','ND I','ADMISSION','test-bursar',null),/must include ACCEPTANCE_FEE as a compulsory, one-time catalog item/);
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

const oneTime=await r.createMysqlFeeCatalogItem({actorUserId:'test-bursar',name:'Admission processing',amount:5000,feeType:'ONE_TIME',category:'COMPULSORY',description:'',feeCode:null,ipAddress:null});
const acceptanceFee=await r.createMysqlFeeCatalogItem({actorUserId:'test-bursar',name:'Admission Acceptance Fee',amount:10000,feeType:'ONE_TIME',category:'COMPULSORY',description:'',feeCode:'ACCEPTANCE_FEE',ipAddress:null});
await r.addMysqlFeeScheduleItem({scheduleId:clone.id,feeCatalogItemId:oneTime.id,amountOverride:null,allocationPriority:1,actorUserId:'test-bursar',ipAddress:null});
await r.addMysqlFeeScheduleItem({scheduleId:clone.id,feeCatalogItemId:acceptanceFee.id,amountOverride:null,allocationPriority:0,actorUserId:'test-bursar',ipAddress:null});
await r.publishMysqlProgramFeeSchedule(clone.id,'test-bursar',null);
const generated=await r.generateMysqlStudentFeeObligations('student-3','programme-1','2026/2027','ND I','ADMISSION','test-bursar',null);
assert.equal(generated.generatedCount,3);assert.equal(generated.skippedCount,0);assert.equal(Number((await r.getMysqlStudentFees('student-3')).find((o:any)=>o.fee_code==='ACCEPTANCE_FEE').balance),10000);
const repeated=await r.generateMysqlStudentFeeObligations('student-3','programme-1','2026/2027','ND I','ADMISSION','test-bursar',null);
assert.equal(repeated.generatedCount,0);assert.equal(repeated.skippedCount,3);
const nextSessionFee=await r.createMysqlFeeCatalogItem({actorUserId:'test-bursar',name:'Next session laboratory',amount:3000,feeType:'PER_SESSION',category:'OPTIONAL',description:'',feeCode:null,ipAddress:null});
const nextSchedule=await r.createMysqlProgramFeeSchedule({programmeId:'programme-1',session:'2027/2028',level:'ND II',actorUserId:'test-bursar',ipAddress:null});
await r.addMysqlFeeScheduleItem({scheduleId:nextSchedule.id,feeCatalogItemId:nextSessionFee.id,amountOverride:null,allocationPriority:1,actorUserId:'test-bursar',ipAddress:null});
await r.publishMysqlProgramFeeSchedule(nextSchedule.id,'test-bursar',null);
const nextGenerated=await r.generateMysqlStudentFeeObligations('student-3','programme-1','2027/2028','ND II','NEW_SESSION','test-bursar',null);
assert.equal(nextGenerated.generatedCount,1);assert.equal(nextGenerated.totalAmount,3000);
await r.unpublishMysqlProgramFeeSchedule(nextSchedule.id,'test-bursar',null);
await r.addMysqlFeeScheduleItem({scheduleId:nextSchedule.id,feeCatalogItemId:oneTime.id,amountOverride:null,allocationPriority:2,actorUserId:'test-bursar',ipAddress:null});
await r.addMysqlFeeScheduleItem({scheduleId:nextSchedule.id,feeCatalogItemId:acceptanceFee.id,amountOverride:null,allocationPriority:0,actorUserId:'test-bursar',ipAddress:null});
await r.publishMysqlProgramFeeSchedule(nextSchedule.id,'test-bursar',null);
const crossSessionOneTime=await r.generateMysqlStudentFeeObligations('student-3','programme-1','2027/2028','ND II','ADMISSION','test-bursar',null);
assert.equal(crossSessionOneTime.generatedCount,0);
assert.equal(crossSessionOneTime.skippedCount,3);
await admin.execute("INSERT INTO edocasti_fee_repo_test.student_fee_obligations (id,student_id,programme_id,session,level,fee_catalog_item_id,fee_name_snapshot,fee_category_snapshot,fee_type_snapshot,allocation_priority_snapshot,amount_due,amount_paid,balance,status,source,generated_at) VALUES ('ob1','student-1','programme-1','2026/2027','ND I',?,'Laboratory materials','OPTIONAL','PER_SESSION',10,1000,0,1000,'UNPAID','NEW_SESSION',NOW(3))",[scheduleFee.id]);
const payment1=await r.recordMysqlFeePayment({studentId:'student-1',amount:600,method:'MANUAL',recordedBy:'test-bursar',idempotencyKey:'idem-1',notes:'manual receipt 1',session:'2026/2027',allocationCategory:null,feeCatalogItemId:null,ipAddress:null});
assert.equal(payment1.allocations.reduce((sum:any,a:any)=>sum+a.amountAllocated,0),600);
const replay=await r.recordMysqlFeePayment({studentId:'student-1',amount:600,method:'MANUAL',recordedBy:'test-bursar',idempotencyKey:'idem-1',notes:'manual receipt 1',session:'2026/2027',allocationCategory:null,feeCatalogItemId:null,ipAddress:null});
assert.equal(replay.id,payment1.id);
await assert.rejects(()=>r.recordMysqlFeePayment({studentId:'student-1',amount:601,method:'MANUAL',recordedBy:'test-bursar',idempotencyKey:'idem-1',notes:'manual receipt 1',session:'2026/2027',allocationCategory:null,feeCatalogItemId:null,ipAddress:null}),/different payment request/);
const payment2=await r.recordMysqlFeePayment({studentId:'student-1',amount:400,method:'MANUAL',recordedBy:'test-bursar',idempotencyKey:'idem-2',notes:'manual receipt 2',session:'2026/2027',allocationCategory:null,feeCatalogItemId:null,ipAddress:null});
assert.equal(payment2.allocations.reduce((sum:any,a:any)=>sum+a.amountAllocated,0),400);
const studentFees=await r.getMysqlStudentFees('student-1');assert.equal(studentFees.length,1);assert.equal(Number((studentFees[0] as any).balance),0);assert.equal((studentFees[0] as any).status,'PAID');
const history=await r.getMysqlStudentPaymentHistory('student-1');assert.equal((history.payments as any[]).length,2);assert.equal((history.allocations as any[]).length,2);
await admin.execute("INSERT INTO edocasti_fee_repo_test.student_fee_obligations (id,student_id,programme_id,session,level,fee_catalog_item_id,fee_name_snapshot,fee_category_snapshot,fee_type_snapshot,allocation_priority_snapshot,amount_due,amount_paid,balance,status,source,generated_at) VALUES ('ob2','student-2','programme-1','2026/2027','ND I',?,'Laboratory materials','OPTIONAL','PER_SESSION',10,1000,0,1000,'UNPAID','NEW_SESSION',NOW(3))",[scheduleFee.id]);
const concurrent=await Promise.allSettled([
 r.recordMysqlFeePayment({studentId:'student-2',amount:700,method:'MANUAL',recordedBy:'test-bursar',idempotencyKey:'idem-concurrent-1',notes:'manual receipt 3',session:'2026/2027',allocationCategory:null,feeCatalogItemId:null,ipAddress:null}),
 r.recordMysqlFeePayment({studentId:'student-2',amount:700,method:'MANUAL',recordedBy:'test-bursar',idempotencyKey:'idem-concurrent-2',notes:'manual receipt 4',session:'2026/2027',allocationCategory:null,feeCatalogItemId:null,ipAddress:null})
]);
assert.equal(concurrent.filter(x=>x.status==='fulfilled').length,1);
assert.equal(concurrent.filter(x=>x.status==='rejected').length,1);
const concurrentFees=await r.getMysqlStudentFees('student-2');assert.equal(Number((concurrentFees[0] as any).balance),300);

const concurrentActivations=await Promise.all([
 r.activateMysqlAdmissionFeeObligations({applicationId:'application-concurrent',studentId:'student-6',programmeId:'programme-1',session:'2026/2027',level:'ND I',activatedBy:'test-bursar',ipAddress:null}),
 r.activateMysqlAdmissionFeeObligations({applicationId:'application-concurrent',studentId:'student-6',programmeId:'programme-1',session:'2026/2027',level:'ND I',activatedBy:'test-bursar',ipAddress:null})
]);
assert.equal(concurrentActivations.filter(x=>x.alreadyCompleted===false).length,1);
assert.equal(concurrentActivations.filter(x=>x.alreadyCompleted===true).length,1);
assert.equal((await r.getMysqlStudentFees('student-6')).length,3);
const activated=await r.activateMysqlAdmissionFeeObligations({applicationId:'application-1',studentId:'student-4',programmeId:'programme-1',session:'2026/2027',level:'ND I',activatedBy:'test-bursar',ipAddress:null});
assert.equal(activated.status,'COMPLETED');assert.equal(activated.alreadyCompleted,false);
const activatedAgain=await r.activateMysqlAdmissionFeeObligations({applicationId:'application-1',studentId:'student-4',programmeId:'programme-1',session:'2026/2027',level:'ND I',activatedBy:'test-bursar',ipAddress:null});
assert.equal(activatedAgain.alreadyCompleted,true);
await assert.rejects(()=>r.activateMysqlAdmissionFeeObligations({applicationId:'application-2',studentId:'student-5',programmeId:'missing-programme',session:'2026/2027',level:'ND I',activatedBy:'test-bursar',ipAddress:null}),/recorded for retry/);
const retryable=await r.listMysqlRetryableAdmissionFeeActivations(10);assert.equal(retryable.length,1);assert.equal((retryable[0] as any).applicationId,'application-2');assert.equal((retryable[0] as any).status,'FAILED');


await admin.execute("INSERT INTO edocasti_fee_repo_test.student_fee_obligations (id,student_id,programme_id,session,level,fee_catalog_item_id,fee_name_snapshot,fee_category_snapshot,fee_type_snapshot,allocation_priority_snapshot,amount_due,amount_paid,balance,status,source,generated_at) VALUES ('ob-paystack','student-paystack','programme-1','2026/2027','ND I',?,'Paystack test obligation','COMPULSORY','PER_SESSION',1,1500,0,1500,'UNPAID','NEW_SESSION',NOW(3))",[nextSessionFee.id]);
const attempt=await r.createMysqlPaystackAttempt({reference:'EDOCASTI-PSK-TEST-0001',idempotencyKey:'paystack-idem-0001',studentId:'student-paystack',obligationId:'ob-paystack',email:'student@example.test',amount:1500,mode:'test',authorizationUrl:'https://checkout.example.test',accessCode:'test-access'});assert.equal(attempt.reused,false);assert.equal(attempt.amount,1500);
const attemptReplay=await r.createMysqlPaystackAttempt({reference:'EDOCASTI-PSK-TEST-0002',idempotencyKey:'paystack-idem-0001',studentId:'student-paystack',obligationId:'ob-paystack',email:'student@example.test',amount:1500,mode:'test',authorizationUrl:'https://checkout.example.test',accessCode:'test-access'});assert.equal(attemptReplay.reference,'EDOCASTI-PSK-TEST-0001');assert.equal(attemptReplay.reused,true);
assert.equal((await r.getMysqlPaystackAttempt('EDOCASTI-PSK-TEST-0001')).status,'PENDING');
const settled=await r.settleMysqlPaystackAttempt({reference:'EDOCASTI-PSK-TEST-0001',studentId:'student-paystack',providerTransactionId:987654321,verifiedAt:new Date()});assert.equal(settled.alreadyProcessed,false);assert.equal(settled.payment.amount,1500);assert.equal(settled.payment.allocations[0].obligationId,'ob-paystack');
const settledReplay=await r.settleMysqlPaystackAttempt({reference:'EDOCASTI-PSK-TEST-0001',studentId:'student-paystack',providerTransactionId:987654321,verifiedAt:new Date()});assert.equal(settledReplay.alreadyProcessed,true);const settledObligations=await r.getMysqlStudentFees('student-paystack');assert.equal(settledObligations[0].status,'PAID');assert.equal(settledObligations[0].fee_code,nextSessionFee.feeCode ?? null);
await assert.rejects(()=>r.settleMysqlPaystackAttempt({reference:'EDOCASTI-PSK-TEST-0001',studentId:'student-other',providerTransactionId:987654321,verifiedAt:new Date()}),/does not belong/);
const acceptanceObligation=(await r.getMysqlStudentFees('student-3')).find((o:any)=>o.fee_code==='ACCEPTANCE_FEE');assert.ok(acceptanceObligation);assert.equal(Number(acceptanceObligation.balance),10000);
const acceptanceAttempt=await r.createMysqlPaystackAttempt({reference:'EDOCASTI-PSK-ACCEPTANCE-0001',idempotencyKey:'paystack-acceptance-0001',studentId:'student-3',obligationId:String(acceptanceObligation.id),email:'acceptance@example.test',amount:10000,mode:'test',authorizationUrl:'https://checkout.example.test',accessCode:'acceptance-access'});
assert.equal(acceptanceAttempt.reused,false);
const acceptanceSettled=await r.settleMysqlPaystackAttempt({reference:'EDOCASTI-PSK-ACCEPTANCE-0001',studentId:'student-3',providerTransactionId:987654322,verifiedAt:new Date()});assert.equal(acceptanceSettled.alreadyProcessed,false);
const acceptanceAfter=(await r.getMysqlStudentFees('student-3')).find((o:any)=>o.fee_code==='ACCEPTANCE_FEE');assert.equal(Number(acceptanceAfter.balance),0);assert.equal(acceptanceAfter.status,'PAID');

const transcriptCatalog=await r.createMysqlFeeCatalogItem({actorUserId:'test-bursar',name:'Transcript processing',amount:12500,feeType:'ONE_TIME',category:'COMPULSORY',description:'per-request transcript charge',feeCode:'TRANSCRIPT_PROCESSING_FEE',ipAddress:null});assert.equal(transcriptCatalog.feeCode,'TRANSCRIPT_PROCESSING_FEE');
const documentRequest=await r.createMysqlDocumentFeeObligation({studentId:'student-doc',programmeId:'programme-1',session:'2026/2027',level:'ND II',documentType:'TRANSCRIPT',feeCode:'TRANSCRIPT_PROCESSING_FEE',createdBy:'test-registrar',ipAddress:null});
assert.equal(documentRequest.amount,12500);assert.equal(documentRequest.balance,12500);assert.equal(documentRequest.status,'PENDING_PAYMENT');const documentPendingReplay=await r.createMysqlDocumentFeeObligation({studentId:'student-doc',programmeId:'programme-1',session:'2026/2027',level:'ND II',documentType:'TRANSCRIPT',feeCode:'TRANSCRIPT_PROCESSING_FEE',createdBy:'test-registrar',ipAddress:null});assert.equal(documentPendingReplay.requestId,documentRequest.requestId);assert.equal(documentPendingReplay.reused,true);
const documentObligation=(await r.getMysqlStudentFees('student-doc')).find((o:any)=>o.id===documentRequest.obligationId);
assert.equal(documentObligation.source,'DOCUMENT_REQUEST');assert.equal(documentObligation.fee_code,'TRANSCRIPT_PROCESSING_FEE');
const documentAttempt=await r.createMysqlPaystackAttempt({reference:'EDOCASTI-PSK-DOCUMENT-0001',idempotencyKey:'paystack-document-0001',studentId:'student-doc',obligationId:documentRequest.obligationId,email:'document@example.test',amount:12500,mode:'test',authorizationUrl:'https://checkout.example.test',accessCode:'document-access'});
assert.equal(documentAttempt.reused,false);
const documentSettled=await r.settleMysqlPaystackAttempt({reference:'EDOCASTI-PSK-DOCUMENT-0001',studentId:'student-doc',providerTransactionId:987654323,verifiedAt:new Date()});
assert.equal(documentSettled.alreadyProcessed,false);
const requestsAfterPayment=await r.getMysqlDocumentRequests('student-doc','TRANSCRIPT');
assert.equal(requestsAfterPayment.length,1);assert.equal(requestsAfterPayment[0].request_status,'ISSUED');assert.equal(Number(requestsAfterPayment[0].balance),0);
const repeatedTranscript=await r.createMysqlDocumentFeeObligation({studentId:'student-doc',programmeId:'programme-1',session:'2026/2027',level:'ND II',documentType:'TRANSCRIPT',feeCode:'TRANSCRIPT_PROCESSING_FEE',createdBy:'test-registrar',ipAddress:null});
assert.notEqual(repeatedTranscript.requestId,documentRequest.requestId);
const manualDocumentRequest=await r.createMysqlDocumentFeeObligation({studentId:'student-doc-manual',programmeId:'programme-1',session:'2026/2027',level:'ND II',documentType:'TRANSCRIPT',feeCode:'TRANSCRIPT_PROCESSING_FEE',createdBy:'test-registrar',ipAddress:null});
const manualDocumentPayment=await r.recordMysqlFeePayment({studentId:'student-doc-manual',amount:12500,method:'MANUAL',recordedBy:'test-bursar',idempotencyKey:'doc-manual-payment-1',notes:'Verified bursary receipt DOC-001',session:'DOCUMENT REQUEST',allocationCategory:null,feeCatalogItemId:null,ipAddress:null});
assert.equal(manualDocumentPayment.amount,12500);
const manualDocumentRows=await r.getMysqlDocumentRequests('student-doc-manual','TRANSCRIPT');
assert.equal(manualDocumentRows[0].request_status,'ISSUED');assert.equal(Number(manualDocumentRows[0].balance),0);
const certificateCatalog=await r.createMysqlFeeCatalogItem({actorUserId:'test-bursar',name:'Final graduation certificate',amount:18000,feeType:'ONE_TIME',category:'COMPULSORY',description:'certificate charge',feeCode:'FINAL_GRADUATION_CERTIFICATE_FEE',ipAddress:null});assert.equal(certificateCatalog.feeCode,'FINAL_GRADUATION_CERTIFICATE_FEE');
const certificateRequest=await r.createMysqlDocumentFeeObligation({studentId:'student-cert',programmeId:'programme-1',session:'2026/2027',level:'ND II',documentType:'FINAL_CERTIFICATE',feeCode:'FINAL_GRADUATION_CERTIFICATE_FEE',createdBy:'test-registrar',ipAddress:null});
assert.equal(certificateRequest.amount,18000);
await assert.rejects(()=>r.createMysqlDocumentFeeObligation({studentId:'student-cert',programmeId:'programme-1',session:'2026/2027',level:'ND II',documentType:'FINAL_CERTIFICATE',feeCode:'FINAL_GRADUATION_CERTIFICATE_FEE',createdBy:'test-registrar',ipAddress:null}),(e:any)=>e.statusCode===409);
await assert.rejects(()=>r.createMysqlDocumentFeeObligation({studentId:'student-no-catalog',programmeId:'programme-1',session:'2026/2027',level:'ND II',documentType:'TRANSCRIPT',feeCode:'MISSING_DOCUMENT_FEE',createdBy:'test-registrar',ipAddress:null}),(e:any)=>e.statusCode===409);

const [a]=await admin.execute('SELECT COUNT(*) AS n FROM edocasti_fee_repo_test.fee_audit_logs');assert.ok(Number((a as any[])[0].n) >= 25);await r.closeMysqlFeeRepository();
}finally{if(made)await admin.query('DROP DATABASE edocasti_fee_repo_test');await admin.end();}
process.stdout.write('MySQL fee catalogue repository transaction and audit tests passed.\\n');
