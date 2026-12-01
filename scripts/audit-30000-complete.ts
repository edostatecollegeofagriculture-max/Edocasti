import fs from "node:fs";
import path from "node:path";
import { getPgClient } from "../server/neon";

const TARGET_INVOICE = "inv-1796048710303";
const TARGET_AMOUNT = 30000;

function money(value: any): number {
  return Number(value ?? 0);
}

function printSection(title: string) {
  console.log("\n" + "=".repeat(72));
  console.log(title);
  console.log("=".repeat(72));
}

function readArray(state: any, key: string): any[] {
  return Array.isArray(state?.[key]) ? state[key] : [];
}

function safeError(error: any) {
  return error?.message || String(error);
}

async function main() {
  const client = await getPgClient();

  if (!client) {
    console.log("Database unavailable.");
    return;
  }

  try {
    const result = await client.query(`
      SELECT state
      FROM public.ecasti_application_state
      LIMIT 1
    `);

    if (!result.rows.length) {
      console.log("No saved application state was found.");
      return;
    }

    let state = result.rows[0].state;
    if (typeof state === "string") state = JSON.parse(state);

    const invoices = readArray(state, "invoices");
    const payments = readArray(state, "payments");
    const audits = readArray(state, "auditLogs");
    const schedules = readArray(state, "feeSchedules");
    const catalog = readArray(state, "feeCatalogItems");
    const scheduleItems = readArray(state, "programFeeScheduleItems");
    const obligations = readArray(state, "studentFeeObligations");
    const allocations = readArray(state, "studentPaymentAllocations");
    const waivers = readArray(state, "feeWaivers");

    const invoice = invoices.find((x: any) => x.id === TARGET_INVOICE);

    printSection("1. TARGET INVOICE");

    if (!invoice) {
      console.log("Target invoice not found.");
    } else {
      console.table([{
        title: invoice.title,
        amount: invoice.amount,
        amountPaid: invoice.amountPaid,
        legacyCredit: invoice.legacyCredit,
        status: invoice.status,
        includesAcceptance: invoice.includesAcceptance,
        consolidated: invoice.isConsolidatedGrouping,
        reconciledBy: invoice.reconciledBy,
        reconciledNotes: invoice.reconciledNotes
      }]);
    }

    printSection("2. PAYMENTS LINKED TO TARGET INVOICE");

    const linkedPayments = payments.filter(
      (p: any) => p.invoiceId === TARGET_INVOICE
    );

    console.table(linkedPayments.map((p: any) => ({
      amount: p.amount,
      status: p.status,
      channel: p.channel,
      paidAt: p.paidAt,
      verifiedBy: p.verifiedBy
    })));

    const verifiedTotal = linkedPayments
      .filter((p: any) => String(p.status).toUpperCase() === "VERIFIED")
      .reduce((sum: number, p: any) => sum + money(p.amount), 0);

    console.log("Linked verified payment total:", verifiedTotal);
    console.log("Invoice recorded amount paid:", invoice?.amountPaid);
    console.log(
      "Difference:",
      money(invoice?.amountPaid) - verifiedTotal
    );

    printSection("3. ALL EXACT ?30,000 FINANCIAL RECORDS");

    const sections: Record<string, any[]> = {
      invoices,
      payments,
      feeSchedules: schedules,
      feeCatalogItems: catalog,
      programFeeScheduleItems: scheduleItems,
      studentFeeObligations: obligations,
      studentPaymentAllocations: allocations,
      feeWaivers: waivers
    };

    let found = 0;

    for (const [section, records] of Object.entries(sections)) {
      const matches = records.filter((record: any) =>
        ["amount", "amountDue", "amountPaid", "balance",
         "legacyCredit", "amount_override", "base_amount_snapshot"]
          .some((key) => money(record?.[key]) === TARGET_AMOUNT)
      );

      if (matches.length) {
        found += matches.length;
        console.log(`\n${section}: ${matches.length} matching record(s)`);

        console.table(matches.map((record: any) => ({
          title: record.title || record.fee_name_snapshot || record.feeNameSnapshot,
          name: record.name || record.fee_name_snapshot,
          category: record.category || record.fee_category_snapshot,
          amount: record.amount,
          amountDue: record.amountDue,
          amountPaid: record.amountPaid,
          balance: record.balance,
          legacyCredit: record.legacyCredit,
          source: record.source,
          status: record.status
        })));
      }
    }

    console.log("\nTotal matching records:", found);

    printSection("4. AUDIT LOGS FOR ?30,000");

    const matchingAudits = audits.filter((a: any) =>
      money(a?.details?.amount) === TARGET_AMOUNT
    );

    console.table(matchingAudits.map((a: any) => ({
      action: a.action,
      resource: a.resource,
      amount: a.details?.amount,
      channel: a.details?.channel,
      timestamp: a.timestamp,
      relatesToTargetInvoice:
        a.details?.invoiceId === TARGET_INVOICE
    })));

    printSection("5. FEE CATALOG IN SAVED APPLICATION STATE");

    console.table(catalog.map((f: any) => ({
      name: f.name,
      feeCode: f.feeCode,
      amount: f.amount,
      category: f.category,
      active: f.isActive
    })));

    printSection("6. APPLICATION FEE SCHEDULES");

    console.table(schedules.map((f: any) => ({
      title: f.title,
      category: f.category,
      amount: f.amount,
      level: f.level,
      session: f.session
    })));

    printSection("7. RELATED OBLIGATIONS AND ALLOCATIONS");

    const studentId = invoice?.studentId;

    const studentObligations = obligations.filter(
      (x: any) => x.studentId === studentId
    );

    const studentAllocations = allocations.filter(
      (x: any) =>
        x.studentId === studentId ||
        x.invoiceId === TARGET_INVOICE
    );

    console.log("Related obligation count:", studentObligations.length);
    console.table(studentObligations.map((x: any) => ({
      feeName: x.fee_name_snapshot || x.feeNameSnapshot,
      amountDue: x.amount_due ?? x.amountDue,
      amountPaid: x.amount_paid ?? x.amountPaid,
      balance: x.balance,
      source: x.source,
      status: x.status
    })));

    console.log("Related allocation count:", studentAllocations.length);
    console.table(studentAllocations.map((x: any) => ({
      amount: x.amount,
      invoiceId: x.invoiceId,
      feeItemId: x.feeItemId
    })));

    printSection("8. LIVE POSTGRESQL FEE CATALOG");

    try {
      const dbCatalog = await client.query(`
        SELECT fee_code, name, amount, category, is_active
        FROM public.fee_catalog
        ORDER BY name
      `);

      console.table(dbCatalog.rows);
    } catch (error) {
      console.log("Could not inspect database fee catalog:", safeError(error));
    }

    printSection("9. SOURCE CODE SEARCH");

    const roots = ["server", "src", "scripts"];
    const extensions = new Set([".ts", ".tsx", ".js", ".jsx"]);
    const ignored = new Set([
      "node_modules", ".git", "dist", "build", ".next"
    ]);

    const pattern = /30000|30_000|30,000|THIRTY_THOUSAND/;

    let sourceMatches = 0;

    function scan(directory: string) {
      if (!fs.existsSync(directory)) return;

      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          if (!ignored.has(entry.name) && !entry.name.endsWith(".bak")) {
            scan(path.join(directory, entry.name));
          }
          continue;
        }

        const file = path.join(directory, entry.name);

        if (!extensions.has(path.extname(file))) continue;
        if (file.endsWith(".bak")) continue;

        let contents: string;

        try {
          contents = fs.readFileSync(file, "utf8");
        } catch {
          continue;
        }

        const lines = contents.split(/\r?\n/);

        lines.forEach((line, index) => {
          if (pattern.test(line)) {
            sourceMatches++;

            if (sourceMatches <= 100) {
              console.log(
                `${file}:${index + 1}: ${line.trim().slice(0, 220)}`
              );
            }
          }
        });
      }
    }

    for (const root of roots) scan(path.resolve(process.cwd(), root));

    console.log("Source matches found:", sourceMatches);
    console.log(
      "Note: matches in test/verification scripts are not automatically production fees."
    );

    printSection("10. DIAGNOSTIC COMPLETE");

    console.log("No database records or source files were changed.");
    console.log("Review this report before making any corrections.");

  } finally {
    client.release();
  }
}

main().catch((error) => {
  console.error("Diagnostic failed:", safeError(error));
  process.exitCode = 1;
});
