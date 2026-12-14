import { getPgClient } from "../server/neon";

const TARGET = "inv-1796048710303";

async function main() {
  const client = await getPgClient();
  if (!client) {
    console.log("Database unavailable.");
    return;
  }

  try {
    const result = await client.query(
      "SELECT state FROM public.ecasti_application_state LIMIT 1"
    );

    let state = result.rows[0]?.state;
    if (typeof state === "string") state = JSON.parse(state);

    const arr = (key: string) =>
      Array.isArray(state?.[key]) ? state[key] : [];

    const invoices = arr("invoices");
    const payments = arr("payments");
    const students = arr("students");

    const invoice = invoices.find((x: any) => x.id === TARGET);
    if (!invoice) {
      console.log("Target invoice not found.");
      return;
    }

    const student = students.find(
      (x: any) => x.id === invoice.studentId
    );

    const acceptanceInvoices = invoices.filter(
      (x: any) =>
        x.studentId === invoice.studentId &&
        /acceptance/i.test(String(x.title || x.category || ""))
    );

    const acceptanceIds = new Set(
      acceptanceInvoices.map((x: any) => x.id)
    );

    const studentPayments = payments.filter(
      (p: any) =>
        p.studentId === invoice.studentId ||
        p.invoiceId === TARGET
    );

    console.log("\nTARGET INVOICE");
    console.table([{
      amount: invoice.amount,
      amountPaid: invoice.amountPaid,
      status: invoice.status,
      includesAcceptance: invoice.includesAcceptance
    }]);

    console.log("\nSTUDENT ACCEPTANCE SETTINGS");
    console.table([{
      acceptanceFeeAmount: student?.acceptanceFeeAmount,
      acceptanceFeePaid: student?.acceptanceFeePaid,
      hasAcceptancePaymentRef: Boolean(student?.acceptancePaymentRef)
    }]);

    console.log("\nSTUDENT PAYMENTS");
    console.table(studentPayments.map((p: any) => ({
      amount: p.amount,
      status: p.status,
      invoiceIsTarget: p.invoiceId === TARGET,
      invoiceIsAcceptance: acceptanceIds.has(p.invoiceId),
      acceptanceFeeItem: String(p.feeItemId || "").startsWith("acceptance-"),
      feeTitle: p.feeTitle || "",
      verifiedBy: p.verifiedBy || ""
    })));

    console.log("\nACCEPTANCE INVOICES");
    console.table(acceptanceInvoices.map((x: any) => ({
      amount: x.amount,
      amountPaid: x.amountPaid,
      status: x.status
    })));

    console.log("\nREAD-ONLY DIAGNOSTIC COMPLETE.");
  } finally {
    client.release();
  }
}

main().catch((error) => {
  console.error("Diagnostic failed:", error?.message || error);
  process.exitCode = 1;
});