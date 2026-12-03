import express from 'express';
import Expense from '../models/Expense.js';
import Shop from '../models/Shop.js';
import { resolveShopId } from '../utils/shopResolver.js';
import pool from '../config/mysql.js';
import { getBranchPrefixForShopId } from '../utils/branchTableManager.js';
import { ALL_BRANCH_PREFIXES } from '../models/dbHelper.js';

const router = express.Router();

// Helper: find an expense record inside the exact branch table when shopId is provided
const findBranchExpense = async (req, id) => {
  const rawShop = req.headers['x-shop-id'] || req.body?.shopId || req.query?.shopId;
  if (rawShop) {
    const resolved = await resolveShopId(rawShop);
    if (resolved) {
      const pfx = await getBranchPrefixForShopId(resolved);
      const [rows] = await pool.query(`SELECT * FROM \`${pfx}__expenses\` WHERE \`id\` = ? LIMIT 1`, [id]).catch(() => [[]]);
      if (rows && rows.length > 0) {
        return { expense: Expense._parseRow(rows[0]), pfx };
      }
    }
  }
  const fallback = await Expense.findById(id);
  if (!fallback) return { expense: null, pfx: null };
  const pfx = await getBranchPrefixForShopId(fallback.shopId || 1);
  return { expense: fallback, pfx };
};

const checkBranchExpenseApproval = async (req, actionType = 'edit') => {
  const userRole = (req.headers['x-user-role'] || req.user?.role || '').toLowerCase();
  if (userRole === 'super_admin') return true;
  const rawShopId = req.headers['x-shop-id'] || req.body?.shopId || req.query?.shopId;
  const sId = await resolveShopId(rawShopId);
  if (!sId) return true;
  try {
    const targetShop = await Shop.findById(sId);
    if (!targetShop) return true;
    if (targetShop.approvalStatus === 'LOCKED') return false;
    if (actionType === 'edit' && Number(targetShop.isEditApproved) === 0) return false;
    if (actionType === 'delete' && Number(targetShop.isDeleteApproved) === 0) return false;
    return true;
  } catch (err) {
    return true;
  }
};

// GET all expenses (optionally filtered by shopId)
router.get('/', async (req, res) => {
  try {
    const rawShopId = req.query.shopId || req.headers['x-shop-id'];
    let filter = {};
    if (rawShopId) {
      const realShopId = await resolveShopId(rawShopId);
      if (realShopId) filter.shopId = realShopId;
    }
    const expenses = await Expense.find(filter).sort({ expenseDate: -1 });
    res.json({ success: true, count: expenses.length, data: expenses });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// GET all expenses for a specific shop
router.get('/shop/:shopId', async (req, res) => {
  try {
    const { shopId } = req.params;
    const realShopId = await resolveShopId(shopId);
    const expenses = await Expense.find({ shopId: realShopId }).sort({ expenseDate: -1 });
    res.json({ success: true, count: expenses.length, data: expenses });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// POST add a new expense
const handleCreateExpense = async (req, res) => {
  try {
    const rawShopId = req.params.shopId || req.body.shopId || req.query.shopId || 1;
    const realShopId = await resolveShopId(rawShopId);
    const { title, category, amount, paymentMethod, paymentSource, expenseDate, notes, createdBy, vehicleNumber, driverName, chalanNumber } = req.body;

    if (!title || amount === undefined || amount === null) {
      return res.status(400).json({ success: false, message: 'Title and amount are required' });
    }

    const source = (paymentSource || paymentMethod || 'CASH').toUpperCase().includes('BANK') ? 'BANK' : 'CASH';

    const expensePayload = {
      shopId: realShopId,
      title,
      category: category || 'Other',
      amount: Number(amount),
      paymentMethod: source,
      paymentSource: source,
      expenseDate: expenseDate ? new Date(expenseDate) : new Date(),
      notes: notes || '',
      vehicleNumber: vehicleNumber || null,
      driverName: driverName || null,
      chalanNumber: chalanNumber || null,
      createdBy: createdBy || 'Shop Admin'
    };

    const newExpense = await Expense.create(expensePayload);
    res.status(201).json({ success: true, data: newExpense });
  } catch (error) {
    console.error('[Expense Create Error]:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

router.post('/', handleCreateExpense);
router.post('/shop/:shopId', handleCreateExpense);

// PUT update an expense by ID
router.put('/:id', async (req, res) => {
  try {
    const canEdit = await checkBranchExpenseApproval(req, 'edit');
    if (!canEdit) {
      return res.status(403).json({ success: false, message: "🔒 Super Admin Approval Required: Edit actions are locked for this branch." });
    }
    const { id } = req.params;
    const { title, category, amount, paymentMethod, paymentSource, expenseDate, notes, createdBy, shopId, vehicleNumber, driverName, chalanNumber } = req.body;
    const updateData = {};
    if (shopId !== undefined) {
      const realShopId = await resolveShopId(shopId);
      if (realShopId) updateData.shopId = realShopId;
    }
    if (title !== undefined) updateData.title = title;
    if (category !== undefined) updateData.category = category;
    if (amount !== undefined) updateData.amount = Number(amount);
    if (paymentMethod !== undefined || paymentSource !== undefined) {
      const source = (paymentSource || paymentMethod || 'CASH').toUpperCase().includes('BANK') ? 'BANK' : 'CASH';
      updateData.paymentMethod = source;
      updateData.paymentSource = source;
    }
    if (expenseDate !== undefined) updateData.expenseDate = new Date(expenseDate);
    if (notes !== undefined) updateData.notes = notes;
    if (vehicleNumber !== undefined) updateData.vehicleNumber = vehicleNumber;
    if (driverName !== undefined) updateData.driverName = driverName;
    if (chalanNumber !== undefined) updateData.chalanNumber = chalanNumber;
    if (createdBy !== undefined) updateData.createdBy = createdBy;

    const { expense: existingExp, pfx } = await findBranchExpense(req, id);
    if (!existingExp) {
      return res.status(404).json({ success: false, message: 'Expense record not found' });
    }

    let updated = null;
    if (pfx) {
      const setClauses = [];
      const setVals = [];
      for (const [k, v] of Object.entries(updateData)) {
        setClauses.push(`\`${k}\` = ?`);
        setVals.push(v);
      }
      if (setClauses.length > 0) {
        setVals.push(id);
        await pool.query(`UPDATE \`${pfx}__expenses\` SET ${setClauses.join(', ')} WHERE \`id\` = ?`, setVals);
      }
      const [uRows] = await pool.query(`SELECT * FROM \`${pfx}__expenses\` WHERE \`id\` = ? LIMIT 1`, [id]).catch(() => [[]]);
      updated = uRows?.[0] ? Expense._parseRow(uRows[0]) : existingExp;
    } else {
      updated = await Expense.findByIdAndUpdate(id, updateData, { new: true });
    }
    res.json({ success: true, data: updated });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 1-CLICK INSTANT PAYMENT CHANNEL TRANSFER (CASH <-> BANK) FOR EXPENSE
router.patch('/:id/transfer-channel', async (req, res) => {
  try {
    const { id } = req.params;
    const { targetMethod, target } = req.body;
    const dest = String(targetMethod || target || 'BANK').toUpperCase();
    const isToBank = dest === 'BANK' || dest === 'BANK_TRANSFER' || dest === 'ONLINE';
    const newMethod = isToBank ? 'BANK' : 'CASH';

    const { expense, pfx } = await findBranchExpense(req, id);
    if (!expense) {
      return res.status(404).json({ success: false, message: 'Expense record not found' });
    }

    let updated = { ...expense, paymentMethod: newMethod, paymentSource: newMethod };
    if (pfx) {
      await pool.query(
        `UPDATE \`${pfx}__expenses\` SET \`paymentMethod\` = ?, \`paymentSource\` = ? WHERE \`id\` = ?`,
        [newMethod, newMethod, id]
      );
      const [uRows] = await pool.query(`SELECT * FROM \`${pfx}__expenses\` WHERE \`id\` = ? LIMIT 1`, [id]).catch(() => [[]]);
      if (uRows?.[0]) updated = Expense._parseRow(uRows[0]);
    } else {
      updated = await Expense.findByIdAndUpdate(id, {
        paymentMethod: newMethod,
        paymentSource: newMethod
      }, { new: true });
    }

    res.json({
      success: true,
      message: `Expense payment method switched to ${newMethod} successfully`,
      data: updated
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// DELETE an expense by ID
router.delete('/:id', async (req, res) => {
  try {
    const canDelete = await checkBranchExpenseApproval(req, 'delete');
    if (!canDelete) {
      return res.status(403).json({ success: false, message: "🔒 Super Admin Approval Required: Delete actions are locked for this branch." });
    }
    const { id } = req.params;
    const { pfx } = await findBranchExpense(req, id);
    if (pfx) {
      await pool.query(`DELETE FROM \`${pfx}__expenses\` WHERE \`id\` = ?`, [id]);
    } else {
      await Expense.findByIdAndDelete(id);
    }
    res.json({ success: true, message: 'Expense deleted successfully' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
