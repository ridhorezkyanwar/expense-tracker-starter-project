import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../main.js", import.meta.url), "utf8");

function makeElement() {
  return {
    textContent: "",
    value: "",
    children: [],
    listeners: {},
    style: {},
    classList: { add() {}, remove() {}, toggle() {} },
    setAttribute() {},
    getAttribute() {
      return null;
    },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    append(...children) {
      this.children.push(...children);
    },
    replaceChildren() {
      this.children = [];
    },
    addEventListener(type, handler) {
      (this.listeners[type] ||= []).push(handler);
    },
    removeEventListener() {},
    querySelector() {
      return makeElement();
    },
    querySelectorAll() {
      return [];
    },
    focus() {},
    reset() {},
  };
}

function createHarness() {
  const byId = new Map();
  const bySelector = new Map();
  const documentListeners = {};
  const alerts = [];
  const store = new Map();

  const element = (map, key) => {
    if (!map.has(key)) map.set(key, makeElement());
    return map.get(key);
  };

  const localStorage = {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
    removeItem(key) {
      store.delete(key);
    },
    clear() {
      store.clear();
    },
  };

  const document = {
    body: makeElement(),
    getElementById(id) {
      return element(byId, id);
    },
    querySelector(selector) {
      return element(bySelector, selector);
    },
    createElement() {
      return makeElement();
    },
    addEventListener(type, handler) {
      (documentListeners[type] ||= []).push(handler);
    },
    dispatchEvent(event) {
      for (const handler of documentListeners[event.type] || []) handler(event);
      return true;
    },
  };

  const context = vm.createContext({
    document,
    window: { localStorage },
    localStorage,
    console,
    Intl,
    Event,
    alert(message) {
      alerts.push(String(message));
    },
  });

  vm.runInContext(source, context, { filename: "main.js" });

  return {
    context,
    byId,
    bySelector,
    store,
    alerts,
    read(expression) {
      return vm.runInContext(expression, context);
    },
    submitForm({ title, amount, date, type }) {
      byId.get("transactionFormTitleInput").value = title;
      byId.get("transactionFormAmountInput").value = amount;
      byId.get("transactionFormDateInput").value = date;
      byId.get("transactionFormTypeSelect").value = type;
      const handler = byId.get("transactionForm").listeners.submit[0];
      handler({ preventDefault() {} });
    },
  };
}

test("formatRupiah groups thousands and rejects non-finite input", () => {
  const harness = createHarness();
  assert.equal(harness.read("formatRupiah(1500000)"), "1.500.000");
  assert.equal(harness.read("formatRupiah('25000')"), "25.000");
  assert.equal(harness.read("formatRupiah('abc')"), "0");
  assert.equal(harness.read("formatRupiah(Infinity)"), "0");
});

test("normalizeTransaction accepts valid records and trims titles", () => {
  const harness = createHarness();
  const result = JSON.parse(
    harness.read(
      "JSON.stringify(normalizeTransaction({ id: 7, title: '  Kopi  ', amount: '25000', type: 'expense', date: '2026-12-08' }))"
    )
  );
  assert.deepEqual(result, {
    id: 7,
    title: "Kopi",
    amount: 25000,
    type: "expense",
    date: "2026-12-08",
  });
});

test("normalizeTransaction rejects unsafe or incomplete records", () => {
  const harness = createHarness();
  const cases = [
    "null",
    "{}",
    "{ id: 1, title: '', amount: 10, type: 'income' }",
    "{ id: 1, title: 'X', amount: 0, type: 'income' }",
    "{ id: 1, title: 'X', amount: -5, type: 'income' }",
    "{ id: 1, title: 'X', amount: NaN, type: 'income' }",
    "{ id: 1, title: 'X', amount: 5, type: 'other' }",
  ];
  for (const value of cases) {
    assert.equal(harness.read(`normalizeTransaction(${value})`), null, value);
  }
});

test("normalizeTransaction blanks malformed dates", () => {
  const harness = createHarness();
  assert.equal(
    harness.read(
      "normalizeTransaction({ id: 1, title: 'X', amount: 5, type: 'income', date: '08-12-2026' }).date"
    ),
    ""
  );
});

test("todayLocalDate returns a real local YYYY-MM-DD date", () => {
  const harness = createHarness();
  const value = harness.read("todayLocalDate()");
  assert.match(value, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(value, harness.read("todayLocalDate()"));
});

test("submitting a valid transaction stores it once", () => {
  const harness = createHarness();
  harness.submitForm({ title: "  Gaji  ", amount: "5000000", date: "2026-12-08", type: "income" });
  const stored = JSON.parse(harness.store.get("transactions"));
  assert.equal(stored.length, 1);
  assert.equal(stored[0].title, "Gaji");
  assert.equal(stored[0].amount, 5000000);
  assert.equal(stored[0].type, "income");
});

test("invalid submissions are blocked with a message", () => {
  const harness = createHarness();
  harness.submitForm({ title: "", amount: "10", date: "2026-12-08", type: "income" });
  harness.submitForm({ title: "X", amount: "0", date: "2026-12-08", type: "income" });
  harness.submitForm({ title: "X", amount: "10", date: "2026-12-08", type: "other" });
  harness.submitForm({ title: "X", amount: "10", date: "", type: "income" });
  assert.equal(harness.read("transactions.length"), 0);
  assert.equal(harness.alerts.length, 4);
});

test("stored data is rendered with textContent, not innerHTML", () => {
  assert.ok(source.includes("title.textContent = transaction.title"));
  assert.ok(!source.includes("title.innerHTML ="));
});
