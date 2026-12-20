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
    .fontSize(7)
    .fillColor('#64748b')
    .text(label.toUpperCase(), x, y, { width, lineBreak: false });

  doc
    .font('Helvetica')
    .fontSize(9)
    .fillColor('#0f172a')
    .text(value || 'N/A', x, y + 12, {
      width,
      height: 25,
      ellipsis: true,
    });
}

function addPhoto(
  doc: PDFKit.PDFDocument,
  photoUrl: string,
  x: number,
  y: number
) {
  if (!photoUrl || !photoUrl.startsWith('data:image/')) return;

  const comma = photoUrl.indexOf(',');
  if (comma < 0) return;

  try {
    const buffer = Buffer.from(photoUrl.slice(comma + 1), 'base64');

    if (buffer.length > 0) {
      doc.image(buffer, x, y, {
        fit: [68, 78],
        align: 'center',
        valign: 'center',
      });

      doc
        .roundedRect(x, y, 68, 78, 4)
        .lineWidth(0.7)
        .strokeColor('#cbd5e1')
        .stroke();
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
    margin: 36,
    autoFirstPage: true,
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

  const pageWidth = doc.page.width;
  const pageHeight = doc.page.height;
  const left = 42;
  const right = pageWidth - 42;
  const contentWidth = right - left;

  // ----------------------------------------------------------
  // INSTITUTION HEADER
  // ----------------------------------------------------------

  doc.rect(0, 0, pageWidth, 82).fill('#047857');

  doc
    .fillColor('#ffffff')
    .font('Helvetica-Bold')
    .fontSize(13)
    .text(
      'EDO STATE COLLEGE OF AGRICULTURE,',
      left,
      17,
      { width: contentWidth, align: 'center', lineBreak: false }
    );

  doc
    .fontSize(13)
    .text(
      'SCIENCE & TECHNOLOGY',
      left,
      34,
      { width: contentWidth, align: 'center', lineBreak: false }
    );

  doc
    .font('Helvetica-Bold')
    .fontSize(9)
    .text('IGUORIAKHI', left, 52, {
      width: contentWidth,
      align: 'center',
      lineBreak: false,
    });

  doc
    .font('Helvetica')
    .fontSize(7)
    .text(
      'EDOCASTI | KNOWLEDGE | INNOVATION | FOOD SECURITY',
      left,
      67,
      { width: contentWidth, align: 'center', lineBreak: false }
    );

  // ----------------------------------------------------------
  // DOCUMENT TITLE AND REFERENCES
  // ----------------------------------------------------------

  doc
    .fillColor('#0f172a')
    .font('Helvetica-Bold')
    .fontSize(15)
    .text('STUDENT ELIGIBILITY & POST-ADMISSION CLEARANCE', left, 99, {
      width: contentWidth,
      align: 'center',
      lineBreak: false,
    });

  doc
    .font('Helvetica')
    .fontSize(7.5)
    .fillColor('#475569')
    .text(
      `Document Reference: ${form.documentReference}  |  Clearance Reference: ${form.clearanceReference}`,
      left,
      122,
      { width: contentWidth, align: 'center', lineBreak: false }
    );

  doc
    .moveTo(left, 140)
    .lineTo(right, 140)
    .lineWidth(0.8)
    .strokeColor('#cbd5e1')
    .stroke();

  // ----------------------------------------------------------
  // STUDENT PROFILE
  // ----------------------------------------------------------

  doc
    .font('Helvetica-Bold')
    .fontSize(9)
    .fillColor('#047857')
    .text('1. STUDENT INFORMATION', left, 153);

  const photoX = right - 76;
  const fieldWidth = 220;

  addPhoto(doc, form.photoUrl, photoX, 174);

  addLabelValue(doc, 'Student Full Name', form.fullName, left, 177, fieldWidth);
  addLabelValue(
    doc,
    'Matriculation Number',
    form.matriculationNumber,
    left + 240,
    177,
    fieldWidth
  );

  addLabelValue(
    doc,
    'Application / Admission Number',
    form.applicationNumber || 'N/A',
    left,
    224,
    fieldWidth
  );

  addLabelValue(
    doc,
    'Programme',
    form.programmeName,
    left + 240,
    224,
    fieldWidth
  );

  addLabelValue(
    doc,
    'Department',
    form.departmentName,
    left,
    271,
    fieldWidth
  );

  // ----------------------------------------------------------
  // ACADEMIC AND ADMISSION DETAILS
  // ----------------------------------------------------------

  doc
    .font('Helvetica-Bold')
    .fontSize(9)
    .fillColor('#047857')
    .text('2. ACADEMIC AND ADMISSION DETAILS', left, 319);

  const colWidth = contentWidth / 3;

  addLabelValue(
    doc,
    'Qualification Level',
    form.qualificationLevel,
    left,
    343,
    colWidth - 12
  );

  addLabelValue(
    doc,
    'Admission Session',
    form.admissionSession,
    left + colWidth,
    343,
    colWidth - 12
  );

  addLabelValue(
    doc,
    'Current Academic Session',
    form.currentAcademicSession,
    left + colWidth * 2,
    343,
    colWidth - 12
  );

  addLabelValue(
    doc,
    'Current Semester',
    form.currentSemester,
    left,
    389,
    colWidth - 12
  );

  addLabelValue(
    doc,
    'Admission Status',
    form.admissionStatus,
    left + colWidth,
    389,
    colWidth - 12
  );

  addLabelValue(
    doc,
    'Eligibility Status',
    'ELIGIBLE',
    left + colWidth * 2,
    389,
    colWidth - 12
  );

  // ----------------------------------------------------------
  // ACCEPTANCE FEE AND VERIFICATION
  // ----------------------------------------------------------

  const clearanceY = 444;
  const clearanceHeight = 116;

  doc
    .roundedRect(left, clearanceY, contentWidth, clearanceHeight, 7)
    .fill('#ecfdf5');

  doc
    .roundedRect(left, clearanceY, contentWidth, clearanceHeight, 7)
    .lineWidth(0.8)
    .strokeColor('#a7f3d0')
    .stroke();

  doc
    .fillColor('#065f46')
    .font('Helvetica-Bold')
    .fontSize(10)
    .text('3. ACCEPTANCE FEE AND CLEARANCE VERIFICATION', left + 15, clearanceY + 13);

  doc
    .font('Helvetica')
    .fontSize(8.5)
    .fillColor('#0f172a')
    .text(`Fee: ${form.acceptanceFee.name || 'N/A'}`, left + 15, clearanceY + 38, {
      width: contentWidth - 30,
      lineBreak: false,
    });

  doc.text(
    `Amount: NGN ${Number(form.acceptanceFee.amount || 0).toLocaleString('en-NG', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`,
    left + 15,
    clearanceY + 57,
    { width: 220, lineBreak: false }
  );

  doc.text(
    `Payment Status: ${form.acceptanceFee.paymentStatus || 'N/A'}`,
    left + 15,
    clearanceY + 77,
    { width: 220, lineBreak: false }
  );

  doc.text(
    `Verification Status: ${form.acceptanceFee.verificationStatus || 'N/A'}`,
    left + 255,
    clearanceY + 77,
    { width: 220, lineBreak: false }
  );

  doc
    .font('Helvetica')
    .fontSize(8)
    .fillColor('#334155')
    .text(
      `Payment Reference: ${form.acceptanceFee.paymentReference || 'N/A'}`,
      left + 15,
      clearanceY + 97,
      { width: contentWidth - 30, lineBreak: false }
    );

  // ----------------------------------------------------------
  // REGISTRY INSTRUCTIONS
  // ----------------------------------------------------------

  doc
    .font('Helvetica-Bold')
    .fontSize(9)
    .fillColor('#047857')
    .text('4. REGISTRY INSTRUCTIONS', left, 580);

  doc
    .font('Helvetica')
    .fontSize(8)
    .fillColor('#475569')
    .text(
      form.registryInstructions || 'Present this document to the Registry for the required post-admission clearance process.',
      left,
      599,
      {
        width: contentWidth,
        height: 48,
        lineGap: 2,
        ellipsis: true,
      }
    );

  // ----------------------------------------------------------
  // SIGNATURES
  // ----------------------------------------------------------

  const signatureY = 692;
  const signatureWidth = 205;

  doc
    .moveTo(left, signatureY)
    .lineTo(left + signatureWidth, signatureY)
    .lineWidth(0.8)
    .strokeColor('#94a3b8')
    .stroke();

  doc
    .moveTo(right - signatureWidth, signatureY)
    .lineTo(right, signatureY)
    .stroke();

  doc
    .font('Helvetica')
    .fontSize(8)
    .fillColor('#475569')
    .text('Authorized Registry Officer', left, signatureY + 9, {
      width: signatureWidth,
      align: 'center',
    });

  doc.text(
    'Registrar / Authorized Signatory',
    right - signatureWidth,
    signatureY + 9,
    { width: signatureWidth, align: 'center' }
  );

  // ----------------------------------------------------------
  // FOOTER
  // ----------------------------------------------------------

  doc
    .moveTo(left, 765)
    .lineTo(right, 765)
    .lineWidth(0.6)
    .strokeColor('#e2e8f0')
    .stroke();

  doc
    .font('Helvetica')
    .fontSize(7)
    .fillColor('#64748b')
    .text(
      `Issued: ${form.clearanceDate}  |  EDOCASTI Student Clearance Document`,
      left,
      778,
      { width: contentWidth, align: 'center', lineBreak: false }
    );

  doc
    .fontSize(6.5)
    .text(
      'Verification endpoint: /api/v1/student/clearance/eligibility-form/pdf',
      left,
      791,
      { width: contentWidth, align: 'center', lineBreak: false }
    );

  // No additional page is created. All content is positioned
  // within the first A4 page.
  doc.end();

  return pdfPromise;
}