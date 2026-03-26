const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const { pool } = require('../db/database');

// GET all payments
router.get('/', auth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT p.*, i.invoice_number, i.service_month,
              c.name AS client_name, c.company AS client_company
       FROM payments p
       JOIN invoices i ON i.id = p.invoice_id
       JOIN clients c ON c.id = p.client_id
       WHERE p.user_id = $1
       ORDER BY p.payment_date DESC, p.created_at DESC`,
      [req.userId]
    );
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch payments' });
  }
});

// POST record a payment against an invoice
router.post('/', auth, async (req, res) => {
  const { invoice_id, amount, payment_date, method, note, source, bank_transaction_id } = req.body;
  if (!invoice_id || !amount)
    return res.status(400).json({ error: 'Invoice ID and amount are required' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Get invoice
    const invResult = await client.query(
      'SELECT * FROM invoices WHERE id=$1 AND user_id=$2 FOR UPDATE',
      [invoice_id, req.userId]
    );
    if (!invResult.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Invoice not found' });
    }
    const inv = invResult.rows[0];

    // Cap payment at balance due
    const payAmount = Math.min(parseFloat(amount), parseFloat(inv.balance_due));
    if (payAmount <= 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Invoice is already fully paid' });
    }

    const newAmountPaid = parseFloat(inv.amount_paid) + payAmount;
    const newBalanceDue = parseFloat(inv.total) - newAmountPaid;
    const newStatus = newBalanceDue <= 0.01 ? 'paid' : 'partial';

    // Update invoice
    await client.query(
      `UPDATE invoices SET amount_paid=$1, balance_due=$2, status=$3, updated_at=NOW()
       WHERE id=$4`,
      [newAmountPaid, Math.max(0, newBalanceDue), newStatus, invoice_id]
    );

    // Record payment
    const payResult = await client.query(
      `INSERT INTO payments
       (user_id, invoice_id, client_id, amount, payment_date, method, note, source, bank_transaction_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [req.userId, invoice_id, inv.client_id,
       payAmount,
       payment_date || new Date().toISOString().slice(0, 10),
       method || 'Manual', note || '', source || 'manual',
       bank_transaction_id || null]
    );

    // If bank transaction, mark it matched
    if (bank_transaction_id) {
      await client.query(
        `UPDATE bank_transactions SET matched=true, matched_to_invoice=$1, matched_to_payment=$2
         WHERE id=$3 AND user_id=$4`,
        [invoice_id, payResult.rows[0].id, bank_transaction_id, req.userId]
      );
    }

    await client.query('COMMIT');
    res.status(201).json({
      payment: payResult.rows[0],
      invoice_status: newStatus,
      balance_remaining: Math.max(0, newBalanceDue)
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(err);
    res.status(500).json({ error: 'Failed to record payment' });
  } finally {
    client.release();
  }
});

// DELETE a payment (reversal)
router.delete('/:id', auth, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const pay = await client.query(
      'SELECT * FROM payments WHERE id=$1 AND user_id=$2',
      [req.params.id, req.userId]
    );
    if (!pay.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Payment not found' });
    }
    const payment = pay.rows[0];

    // Reverse the payment on the invoice
    const inv = await client.query(
      'SELECT * FROM invoices WHERE id=$1 FOR UPDATE', [payment.invoice_id]
    );
    if (inv.rows.length) {
      const invoice = inv.rows[0];
      const newPaid = Math.max(0, parseFloat(invoice.amount_paid) - parseFloat(payment.amount));
      const newBalance = parseFloat(invoice.total) - newPaid;
      const newStatus = newPaid <= 0 ? 'sent' : 'partial';
      await client.query(
        'UPDATE invoices SET amount_paid=$1, balance_due=$2, status=$3, updated_at=NOW() WHERE id=$4',
        [newPaid, newBalance, newStatus, invoice.id]
      );
    }

    await client.query('DELETE FROM payments WHERE id=$1', [req.params.id]);
    await client.query('COMMIT');
    res.json({ success: true, message: 'Payment reversed successfully' });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: 'Failed to reverse payment' });
  } finally {
    client.release();
  }
});

module.exports = router;
