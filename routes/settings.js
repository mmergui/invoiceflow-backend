const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const { pool } = require('../db/database');

// GET settings
router.get('/', auth, async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM settings WHERE user_id=$1', [req.userId]);
    if (!result.rows.length) return res.status(404).json({ error: 'Settings not found' });
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch settings' });
  }
});

// PUT update settings
router.put('/', auth, async (req, res) => {
  const { biz_name, your_name, address, phone, email, due_days, invoice_prefix, default_note } = req.body;
  try {
    const result = await pool.query(
      `UPDATE settings SET
         biz_name=COALESCE($1,biz_name),
         your_name=COALESCE($2,your_name),
         address=COALESCE($3,address),
         phone=COALESCE($4,phone),
         email=COALESCE($5,email),
         due_days=COALESCE($6,due_days),
         invoice_prefix=COALESCE($7,invoice_prefix),
         default_note=COALESCE($8,default_note),
         updated_at=NOW()
       WHERE user_id=$9 RETURNING *`,
      [biz_name, your_name, address, phone, email,
       due_days ? parseInt(due_days) : null,
       invoice_prefix, default_note, req.userId]
    );
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: 'Failed to update settings' });
  }
});

// GET dashboard summary stats
router.get('/dashboard', auth, async (req, res) => {
  try {
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().slice(0, 10);

    const [outstanding, collectedThisMonth, partialCount, clientCount, recentInvoices] = await Promise.all([
      pool.query(`SELECT COALESCE(SUM(balance_due),0) AS total FROM invoices WHERE user_id=$1 AND status!='paid'`, [req.userId]),
      pool.query(`SELECT COALESCE(SUM(amount),0) AS total FROM payments WHERE user_id=$1 AND payment_date>=$2`, [req.userId, monthStart]),
      pool.query(`SELECT COALESCE(SUM(balance_due),0) AS total FROM invoices WHERE user_id=$1 AND status='partial'`, [req.userId]),
      pool.query(`SELECT COUNT(*) AS total FROM clients WHERE user_id=$1 AND active=true`, [req.userId]),
      pool.query(
        `SELECT i.*, c.name AS client_name, c.company FROM invoices i
         JOIN clients c ON c.id = i.client_id
         WHERE i.user_id=$1 ORDER BY i.created_at DESC LIMIT 10`,
        [req.userId]
      )
    ]);

    res.json({
      outstanding: parseFloat(outstanding.rows[0].total),
      collected_this_month: parseFloat(collectedThisMonth.rows[0].total),
      partial_balance: parseFloat(partialCount.rows[0].total),
      active_clients: parseInt(clientCount.rows[0].total),
      recent_invoices: recentInvoices.rows
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch dashboard' });
  }
});

module.exports = router;
