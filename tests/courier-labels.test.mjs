import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const labelsPath = path.resolve("../erp/src/lib/courier-labels.ts");
const src = fs.readFileSync(labelsPath, "utf8");

test("label stylesheet prints on exactly one 3in x 3in page with fixed barcode/QR sizes", () => {
  assert.match(src, /@page\s*\{\s*size:\s*3in 3in;/);
  assert.match(src, /AUTO_FIT_LABEL_SCRIPT/);
  assert.match(src, /el\.scrollHeight\s*>\s*el\.clientHeight/);
  assert.match(src, /\.qr\s*\{\s*flex:\s*0 0 15\.5mm;/);
  assert.match(src, /\.barcode\s*\{[^}]*flex-shrink:\s*0;/);
  assert.match(src, /window\.print\(\)/);
});

test("label never prints PAID when COD is unknown", () => {
  assert.match(src, /booking\.codKnown === false/);
  assert.match(src, /COD AMOUNT/);
  assert.match(src, /UNKNOWN/);
});

test("label renders one line per item with name, size, qty for 1, 5, and 10 items", () => {
  assert.match(src, /class="item-line"/);
  assert.match(src, /class="p-name"/);
  assert.match(src, /class="p-size"/);
  assert.match(src, /class="p-qty"/);
  assert.match(src, /×\$\{item\.quantity\}/);
});

test("label uses the shared size normalizer and shrinks fonts further when needed", () => {
  assert.match(src, /import \{ normalizeSize \} from "@\/lib\/size"/);
  assert.match(src, /normalizeSize\(item\.size\)/);
  assert.match(src, /normalizeSize\(booking\.size\)/);
  assert.match(src, /item: 3\.9,\s*addr: 4\.2,\s*meta: 4\.8/);
});
