import PDFDocument from 'pdfkit';
import type { ClearanceFormData } from './studentClearance';

function addLabelValue(
  doc: PDFKit.PDFDocument,
  label: string,
  value: string,
  x: number,
  y: number,
  width: number
) {
  doc
    .font('Helvetica-Bold')
    .fontSize(8)
    .fillColor('#475569')
    .text(label.toUpperCase(), x, y, { width });
  doc
    .font('Helvetica')
    .fontSize(10)
    .fillColor('#0f172a')
    .text(value || 'N/A', x, y + 13, { width });
}

function addPhoto(doc: PDFKit.PDFDocument, photoUrl: string, x: number, y: number) {
  if (!photoUrl.startsWith('data:image/')) return;
  const comma = photoUrl.indexOf(',');
  if (comma < 0) return;
  try {
    const buffer = Buffer.from(photoUrl.slice(comma + 1), 'base64');
    if (buffer.length > 0) {
      doc.image(buffer, x, y, { width: 82, height: 96, fit: [82, 96] });
    }
  } catch (error) {
    console.warn(
      '[EDOCASTI] Optional student photo could not be embedded in the clearance PDF:',
      error instanceof Error ? error.message : 'Unknown image error'
    );
  }
}

export async function generateStudentClearancePdf(
  form: ClearanceFormData
): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4',
    margin: 42,
    info: {
      Title: 'Student Eligibility and Post-Admission Clearance Form',
      Author: 'EDOCASTI',
      Subject: 'Post-admission clearance eligibility',
    },
  });

  const chunks: Buffer[] = [];
  const pdfPromise = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  doc.rect(0, 0, doc.page.width, 92).fill('#047857');
  doc
    .fillColor('#ffffff')
    .font('Helvetica-Bold')
    .fontSize(16)
    .text('EDO STATE COLLEGE OF AGRICULTURE, SCIENCE & TECHNOLOGY', 42, 24, {
      width: doc.page.width - 84,
      align: 'center',
    });
  doc
    .fontSize(12)
    .text('IGUORIAKHI', 42, 48, {
      width: doc.page.width - 84,
      align: 'center',
    });
  doc
    .fontSize(9)
    .text('EDOCASTI • KNOWLEDGE • INNOVATION • FOOD SECURITY', 42, 68, {
      width: doc.page.width - 84,
      align: 'center',
    });

  doc
    .fillColor('#0f172a')
    .font('Helvetica-Bold')
    .fontSize(17)
    .text('Student Eligibility and Post-Admission Clearance Form', 42, 118, {
      width: doc.page.width - 84,
      align: 'center',
    });

  doc
    .font('Helvetica')
    .fontSize(9)
    .fillColor('#475569')
    .text(
      `Document Reference: ${form.documentReference}   |   Clearance Reference: ${form.clearanceReference}`,
      42,
      146,
      { width: doc.page.width - 84, align: 'center' }
    );

  const contentTop = 178;
  addPhoto(doc, form.photoUrl, doc.page.width - 126, contentTop);

  const leftWidth = doc.page.width - 186;
  addLabelValue(doc, 'Student Full Name', form.fullName, 42, contentTop, leftWidth);
  addLabelValue(
    doc,
    'Matriculation Number',
    form.matriculationNumber,
    42,
    contentTop + 50,
    leftWidth
  );
  addLabelValue(
    doc,
    'Application / Admission Number',
    form.applicationNumber || 'N/A',
    42,
    contentTop + 100,
    leftWidth
  );
  addLabelValue(doc, 'Programme', form.programmeName, 42, contentTop + 150, leftWidth);
  addLabelValue(
    doc,
    'Department',
    form.departmentName,
    42,
    contentTop + 200,
    leftWidth
  );

  const rowTwoY = contentTop + 266;
  addLabelValue(
    doc,
    'Qualification Level',
    form.qualificationLevel,
    42,
    rowTwoY,
    155
  );
  addLabelValue(
    doc,
    'Admission Session',
    form.admissionSession,
    218,
    rowTwoY,
    155
  );
  addLabelValue(
    doc,
    'Current Academic Session',
    form.currentAcademicSession,
    394,
    rowTwoY,
    155
  );

  const rowThreeY = rowTwoY + 50;
  addLabelValue(doc, 'Current Semester', form.currentSemester, 42, rowThreeY, 155);
  addLabelValue(doc, 'Admission Status', form.admissionStatus, 218, rowThreeY, 155);
  addLabelValue(doc, 'Eligibility Status', 'ELIGIBLE', 394, rowThreeY, 155);

  const clearanceY = rowThreeY + 82;
  doc
    .roundedRect(42, clearanceY, doc.page.width - 84, 116, 8)
    .fill('#ecfdf5');
  doc
    .fillColor('#065f46')
    .font('Helvetica-Bold')
    .fontSize(12)
    .text('Acceptance Fee and Clearance Verification', 58, clearanceY + 18);
  doc
    .font('Helvetica')
    .fontSize(10)
    .fillColor('#0f172a')
    .text(`Fee: ${form.acceptanceFee.name}`, 58, clearanceY + 43);
  doc.text(
    `Amount: NGN ${form.acceptanceFee.amount.toLocaleString('en-NG', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`,
    58,
    clearanceY + 61
  );
  doc.text(
    `Payment: ${form.acceptanceFee.paymentStatus} • Verification: ${form.acceptanceFee.verificationStatus}`,
    58,
    clearanceY + 79
  );
  doc.text(
    `Payment Reference: ${form.acceptanceFee.paymentReference}`,
    58,
    clearanceY + 97
  );

  const instructionsY = clearanceY + 142;
  doc
    .font('Helvetica-Bold')
    .fontSize(10)
    .fillColor('#0f172a')
    .text('Registry Instructions', 42, instructionsY);
  doc
    .font('Helvetica')
    .fontSize(9)
    .fillColor('#475569')
    .text(form.registryInstructions, 42, instructionsY + 18, {
      width: doc.page.width - 84,
      lineGap: 3,
    });

  const signatureY = instructionsY + 84;
  doc
    .moveTo(42, signatureY)
    .lineTo(245, signatureY)
    .strokeColor('#94a3b8')
    .stroke();
  doc
    .moveTo(doc.page.width - 245, signatureY)
    .lineTo(doc.page.width - 42, signatureY)
    .stroke();
  doc
    .font('Helvetica')
    .fontSize(8)
    .fillColor('#475569')
    .text('Authorized Registry Officer', 42, signatureY + 8, {
      width: 203,
      align: 'center',
    });
  doc.text(
    'Registrar / Authorized Signatory',
    doc.page.width - 245,
    signatureY + 8,
    { width: 203, align: 'center' }
  );

  doc
    .fontSize(8)
    .fillColor('#64748b')
    .text(
      `Issued: ${form.clearanceDate} • Verification URL: /api/v1/student/clearance/eligibility-form/pdf`,
      42,
      doc.page.height - 62,
      { width: doc.page.width - 84, align: 'center' }
    );

  doc.end();
  return pdfPromise;
}
