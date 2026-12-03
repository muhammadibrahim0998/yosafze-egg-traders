/**
 * Shared financial calculation helpers used across Dashboard, Sales Report,
 * Profit Report, Expenses Report, Today History, and Customer Payment Ledger
 * so Cash, Bank, Deductions, and Net Sales numbers stay 100% consistent.
 */

export const isBankPaymentMethod = (record) => {
  if (!record) return false;
  const raw = String(record.paymentSource || record.paymentMethod || '').toUpperCase();
  return raw.includes('BANK') || raw.includes('ONLINE') || raw.includes('EASYPAISA');
};

export const isDateSameDay = (rawDate, referenceDate = new Date()) => {
  if (!rawDate) return false;
  const d = new Date(rawDate);
  if (isNaN(d.getTime())) return false;

  if (d.toDateString() === referenceDate.toDateString()) return true;

  const pad = (n) => String(n).padStart(2, '0');
  const dLocal = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const refLocal = `${referenceDate.getFullYear()}-${pad(referenceDate.getMonth() + 1)}-${pad(referenceDate.getDate())}`;
  if (dLocal === refLocal) return true;

  try {
    return d.toISOString().split('T')[0] === referenceDate.toISOString().split('T')[0];
  } catch {
    return false;
  }
};

export const getDamagedLossAmount = (d) => {
  if (!d) return 0;
  if (Number(d.totalLoss) > 0) return Number(d.totalLoss);
  if (Number(d.lossAmount) > 0) return Number(d.lossAmount);
  if (Number(d.amount) > 0) return Number(d.amount);

  const uPrice = Number(d.unitPrice) || 0;
  if (uPrice > 0) {
    const pQ = Number(d.petiQuantity) || 0;
    const tQ = Number(d.trayQuantity) || 0;
    const eQ = Number(d.eggQuantity) || 0;
    const u = String(d.unitType || 'egg').toLowerCase().trim();
    if (pQ > 0 || tQ > 0 || eQ > 0) {
      if (u === 'peti') return Math.round((pQ * uPrice) + (tQ * (uPrice / 12)) + (eQ * (uPrice / 360)));
      if (u === 'tray') return Math.round((pQ * (uPrice * 12)) + (tQ * uPrice) + (eQ * (uPrice / 30)));
      return Math.round((pQ * (uPrice * 360)) + (tQ * (uPrice * 30)) + (eQ * uPrice));
    }
    return Math.round((Number(d.quantity || d.deductedEggs || 0) * uPrice));
  }
  return 0;
};

export const getFuelPaidAmount = (f) => {
  if (!f) return 0;
  const paid = Number(f.paidAmount);
  if (paid > 0) return paid;
  const pMethod = String(f.paymentMethod || 'CASH').toUpperCase();
  if (pMethod.includes('CREDIT') || Number(f.dueAmount) > 0) return 0;
  return Number(f.totalAmount) || 0;
};

/**
 * Summarize expenses, fuel, and damaged losses for any pre-filtered arrays.
 */
export const summarizeFinancialDeductions = ({
  expenses = [],
  fuelExpenses = [],
  damagedProducts = [],
  receivedCheques = []
} = {}) => {
  let shopExpTotal = 0;
  let shopExpCash = 0;
  let shopExpBank = 0;

  (expenses || []).forEach((e) => {
    if (!e) return;
    const amt = Number(e.amount) || 0;
    shopExpTotal += amt;
    if (isBankPaymentMethod(e)) shopExpBank += amt;
    else shopExpCash += amt;
  });

  let fuelTotal = 0;
  let fuelCash = 0;
  let fuelBank = 0;
  let fuelCredit = 0;
  let fuelLiters = 0;

  (fuelExpenses || []).forEach((f) => {
    if (!f) return;
    const tot = Number(f.totalAmount) || 0;
    const paid = getFuelPaidAmount(f);
    const due = Number(f.dueAmount) || 0;
    fuelTotal += tot;
    fuelLiters += Number(f.liters) || 0;
    if (due > 0) fuelCredit += due;

    if (paid > 0) {
      if (isBankPaymentMethod(f)) fuelBank += paid;
      else fuelCash += paid;
    }
  });

  let damagedTotal = 0;
  let damagedEggs = 0;

  (damagedProducts || []).forEach((d) => {
    if (!d) return;
    damagedTotal += getDamagedLossAmount(d);
    const eggs =
      Number(d.deductedEggs) > 0
        ? Number(d.deductedEggs)
        : Number(d.eggQuantity || 0) +
          Number(d.petiQuantity || 0) * 360 +
          Number(d.trayQuantity || 0) * 30 ||
          Number(d.quantity) ||
          0;
    damagedEggs += eggs;
  });

  let cashCheques = 0;
  let bankCheques = 0;

  (receivedCheques || []).forEach((c) => {
    if (!c) return;
    if (String(c.status || '').toUpperCase() !== 'CLEARED') return;
    const amt = Number(c.amount) || 0;
    if (String(c.channel || '').toUpperCase() === 'BANK') bankCheques += amt;
    else if (String(c.channel || '').toUpperCase() === 'CASH') cashCheques += amt;
  });

  const cashCut = shopExpCash + fuelCash;
  const bankCut = shopExpBank + fuelBank;
  const totalDeductions = shopExpTotal + fuelTotal + damagedTotal;

  return {
    shopExpTotal,
    shopExpCash,
    shopExpBank,
    fuelTotal,
    fuelCash,
    fuelBank,
    fuelCredit,
    fuelLiters,
    damagedTotal,
    damagedEggs,
    cashCheques,
    bankCheques,
    cashCut,
    bankCut,
    totalDeductions
  };
};
