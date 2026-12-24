// Load the reviewed catalogue CSV into the Inventory collection.
//
//   node load-catalogue.js                 dry run - validates, writes nothing
//   node load-catalogue.js --apply         insert/update rows marked CONFIRM
//   node load-catalogue.js --apply --purge-test-data   also delete the two test products
//
// Safe to re-run: rows are matched on Itemcode and updated in place, so editing
// the CSV and loading again corrects the catalogue rather than duplicating it.
const fs = require('fs');
const mongoose = require('mongoose');

const path = require('path');
// defaults to the CSV beside the repo; pass another path as the first argument
const CSV = process.argv.find((a) => a.endsWith('.csv'))
  || path.join(__dirname, '..', '..', 'catalogue-draft.csv');
const APPLY = process.argv.includes('--apply');
const PURGE = process.argv.includes('--purge-test-data');
const TEST_PRODUCT_CODES = ['LOY-001', 'HSN3134']; // the two junk rows currently in stock

function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const head = rows.shift();
  return rows.filter((r) => r.some((c) => c.trim()))
             .map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] ?? '').trim()])));
}

const num = (v) => {
  if (v === '' || v == null) return null;
  const n = Number(String(v).replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? n : null;
};

(async () => {
  const all = parseCsv(fs.readFileSync(CSV, 'utf8'));
  const wanted = all.filter((r) => r.Action === 'CONFIRM' || r.Action === 'IMPORT');
  console.log(`${CSV}`);
  console.log(`  ${all.length} rows, ${wanted.length} marked CONFIRM/IMPORT for loading\n`);

  const errors = [], ready = [];
  const seen = new Set();

  for (const r of wanted) {
    const where = r.Itemcode || r.Model || '(blank row)';
    const problems = [];

    if (!r.Itemcode) problems.push('Itemcode is empty - give it a part number');
    else if (seen.has(r.Itemcode.toUpperCase())) problems.push(`Itemcode "${r.Itemcode}" appears twice`);
    seen.add((r.Itemcode || '').toUpperCase());

    if (!r.Model) problems.push('Model/description is empty');

    const price = num(r.PriceHigh) != null && num(r.PriceLow) === num(r.PriceHigh)
      ? num(r.PriceLow) : num(r.ConfirmedPrice ?? '');
    const finalPrice = num(r.ConfirmedPrice) ?? (num(r.PriceLow) === num(r.PriceHigh) ? num(r.PriceLow) : null);
    if (finalPrice == null)
      problems.push('price is ambiguous - add a "ConfirmedPrice" column value (recorded range was '
        + `${r.PriceLow || '?'} to ${r.PriceHigh || '?'})`);

    const stock = num(r.OpeningStock);
    if (stock == null) problems.push('OpeningStock is empty - put 0 if you hold none');

    if (!r.SuggestedHSN) problems.push('no HSN code - required on a B2B invoice');
    else if (!/^\d{4}(\d{2})?(\d{2})?$/.test(r.SuggestedHSN))
      problems.push(`HSN "${r.SuggestedHSN}" is not 4, 6 or 8 digits`);

    if (problems.length) errors.push({ where, problems });
    else ready.push({
      Itemcode: r.Itemcode,
      Model: r.Model,
      Brand: r.Brand || '',
      Category: r.Category || '',
      UOM: r.UOM || 'Nos',
      HSNCode: r.SuggestedHSN,
      price: finalPrice,
      Inward: stock,
      Outward: 0,
      Current: stock,
    });
  }

  if (errors.length) {
    console.log(`NOT READY - ${errors.length} row(s) need attention in the CSV:\n`);
    for (const e of errors) {
      console.log('  ' + e.where);
      e.problems.forEach((p) => console.log('      - ' + p));
    }
    console.log('');
  }

  console.log(`${ready.length} row(s) ready to load:`);
  ready.forEach((p) => console.log('  ' + p.Itemcode.padEnd(30) + String(p.price).padStart(9)
    + '   stock ' + String(p.Inward).padStart(4) + '   HSN ' + p.HSNCode + '   ' + p.Model.slice(0, 40)));

  if (!APPLY) {
    console.log('\nDRY RUN - nothing written. Re-run with --apply once the CSV is ready.');
    return;
  }
  if (errors.length) {
    console.log('\nRefusing to write while rows have problems. Fix the CSV and re-run.');
    process.exit(1);
  }

  const line = fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8')
    .split(/\r?\n/).find((l) => l.trim().startsWith('MONGODB'));
  const uri = line.slice(line.indexOf('=') + 1).trim().replace(/^['"]|['"]$/g, '');
  await mongoose.connect(uri);
  const col = mongoose.connection.db.collection('inventories');

  let inserted = 0, updated = 0;
  for (const p of ready) {
    const existing = await col.findOne({ Itemcode: p.Itemcode });
    if (existing) {
      // keep the live stock movement, only refresh the master data
      await col.updateOne({ _id: existing._id }, { $set: {
        Model: p.Model, Brand: p.Brand, Category: p.Category,
        UOM: p.UOM, HSNCode: p.HSNCode, price: p.price, updatedAt: new Date(),
      } });
      updated++;
    } else {
      await col.insertOne({
        productId: 'PROD-' + p.Itemcode.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 16),
        ...p, createdAt: new Date(), updatedAt: new Date(), __v: 0,
      });
      inserted++;
    }
  }
  console.log(`\ninserted ${inserted}, updated ${updated}`);

  if (PURGE) {
    const res = await col.deleteMany({ Itemcode: { $in: TEST_PRODUCT_CODES } });
    console.log(`removed ${res.deletedCount} test product(s): ${TEST_PRODUCT_CODES.join(', ')}`);
  } else {
    console.log(`test products left in place (${TEST_PRODUCT_CODES.join(', ')}). Add --purge-test-data to remove them.`);
  }

  console.log('catalogue now holds ' + await col.countDocuments() + ' products');
  await mongoose.disconnect();
})().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });
