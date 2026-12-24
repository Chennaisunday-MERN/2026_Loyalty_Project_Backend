/**
 * Builds a proforma invoice from the quotation that preceded it.
 *
 * Until now the proforma screen opened empty and every line was re-keyed from
 * a quotation already in the database — including the HSN code, which the save
 * then discarded. This maps one to the other so the figures are carried, not
 * retyped.
 *
 * Pure functions: no database, no HTTP, so the mapping is testable on its own.
 */

export interface QuotationProduct {
  HSNCode?: string;
  UnitDescription?: string;
  Description?: string;
  UOM?: string;
  Quantity?: string | number;
  UnitPrice?: string | number;
  Total?: string | number;
  LP?: string | number;
}

export interface Quotation {
  EnquiryNo?: string;
  Eid?: string;
  ReferenceNumber?: string;
  products?: QuotationProduct[];
  Gst?: string | number;
  Freight?: string | number;
  Discount?: string | number;
  PayableAmount?: string | number;
  financialYear?: string;
  Status?: string;
  createdAt?: string | Date;
}

export interface PrefillRow {
  sno: number;
  hsnCode: string;
  unitDescription: string;
  uom: string;
  quantity: number | '';
  unitPrice: number | '';
  total: number;
}

export interface Prefill {
  source: {
    EnquiryNo: string;
    quotationRef: string;
    quotationStatus: string;
  };
  name: string;
  address: string;
  gstField: string;
  yourRef: string;
  gstPercentage: string;
  freight: string;
  financialYear: string;
  rows: PrefillRow[];
  warnings: string[];
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? n : null;
};

const text = (v: unknown): string => String(v ?? '').replace(/\s+/g, ' ').trim();

/** An HSN code is 4, 6 or 8 digits. Anything else was never a real code. */
export function isValidHsn(v: unknown): boolean {
  const s = text(v).replace(/\s/g, '');
  return /^\d{4}$/.test(s) || /^\d{6}$/.test(s) || /^\d{8}$/.test(s);
}

/**
 * Join the two description fields a quotation carries, without repeating
 * either when one already contains the other.
 */
export function describeProduct(p: QuotationProduct): string {
  const unit = text(p.UnitDescription);
  const extra = text(p.Description);
  if (!extra) return unit;
  if (!unit) return extra;
  if (unit.toLowerCase().includes(extra.toLowerCase())) return unit;
  return `${unit} - ${extra}`;
}

export function mapQuotationRows(products: QuotationProduct[] = []): {
  rows: PrefillRow[];
  warnings: string[];
} {
  const warnings: string[] = [];
  const rows: PrefillRow[] = [];

  products.forEach((p, i) => {
    const description = describeProduct(p);
    if (!description) {
      warnings.push(`Line ${i + 1} on the quotation has no description and was skipped`);
      return;
    }

    const quantity = num(p.Quantity);
    const unitPrice = num(p.UnitPrice);
    const statedTotal = num(p.Total);
    const computed = quantity != null && unitPrice != null ? quantity * unitPrice : null;

    // Prefer the arithmetic; flag when the quotation disagreed with itself.
    if (computed != null && statedTotal != null && Math.abs(computed - statedTotal) > 1) {
      warnings.push(
        `Line ${i + 1} (${description}): quotation total ${statedTotal} does not match ` +
          `${quantity} x ${unitPrice} = ${computed}. Using ${computed}.`,
      );
    }

    const hsn = text(p.HSNCode);
    if (!hsn) warnings.push(`Line ${i + 1} (${description}) has no HSN code on the quotation`);
    else if (!isValidHsn(hsn)) {
      warnings.push(`Line ${i + 1} (${description}) has HSN "${hsn}", which is not 4, 6 or 8 digits`);
    }

    rows.push({
      sno: rows.length + 1,
      // Carry an invalid code through rather than silently blanking it: the
      // reviewer must see what the quotation actually said.
      hsnCode: hsn,
      unitDescription: description,
      uom: text(p.UOM) || 'Nos',
      quantity: quantity ?? '',
      unitPrice: unitPrice ?? '',
      total: computed ?? statedTotal ?? 0,
    });
  });

  return { rows, warnings };
}

/** Customer identity, preferring the converted record over the raw enquiry. */
export function resolveCustomer(
  enquiry: any,
  conversion: any,
  enquiryNo: string,
): { name: string; address: string; gstField: string; warnings: string[] } {
  const warnings: string[] = [];
  const line = (conversion?.customerconvert || []).find((c: any) => c?.EnquiryNo === enquiryNo);
  const billing = line?.BillingAddressDetails;

  const name =
    text(conversion?.companyName) ||
    text(enquiry?.LeadDetails?.companyName) ||
    text(enquiry?.LeadDetails?.clientName);

  const addressParts = billing
    ? [billing.BillingAddress, billing.BillingCity, billing.BillingState, billing.BillingPostalCode]
    : [
        enquiry?.AddressDetails?.Address,
        enquiry?.AddressDetails?.City,
        enquiry?.AddressDetails?.State,
        enquiry?.AddressDetails?.PostalCode,
      ];
  const address = addressParts.map(text).filter(Boolean).join(', ');

  const gstField = text(conversion?.GSTNnumber);

  if (!name) warnings.push('No company name found on the enquiry or the converted customer');
  if (!address) warnings.push('No address found - fill it in before issuing');
  if (!gstField) {
    warnings.push(
      billing
        ? 'The converted customer has no GST number recorded'
        : 'This enquiry has not been converted yet, so no GST number or billing address is available',
    );
  }

  return { name, address, gstField, warnings };
}

export function buildPrefill(args: {
  enquiryNo: string;
  quotation: Quotation | null;
  enquiry: any;
  conversion: any;
}): Prefill {
  const { enquiryNo, quotation, enquiry, conversion } = args;

  const customer = resolveCustomer(enquiry, conversion, enquiryNo);
  const { rows, warnings: rowWarnings } = mapQuotationRows(quotation?.products || []);

  const warnings = [...customer.warnings, ...rowWarnings];
  if (!quotation) warnings.unshift('No quotation found for this enquiry - nothing to carry forward');
  else if (!rows.length) warnings.push('The quotation has no usable product lines');

  const gst = num(quotation?.Gst);
  const freight = num(quotation?.Freight);

  return {
    source: {
      EnquiryNo: enquiryNo,
      quotationRef: text(quotation?.ReferenceNumber),
      quotationStatus: text(quotation?.Status),
    },
    name: customer.name,
    address: customer.address,
    gstField: customer.gstField,
    yourRef: text(quotation?.ReferenceNumber),
    gstPercentage: gst != null ? String(gst) : '18',
    freight: freight != null ? String(freight) : '',
    financialYear: text(quotation?.financialYear),
    rows,
    warnings,
  };
}
