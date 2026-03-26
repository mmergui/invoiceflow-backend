const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const { pool } = require('../db/database');

// GET all clients
router.get('/', auth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT c.*,
        COALESCE(SUM(CASE WHEN i.status != 'paid' THEN i.balance_due ELSE 0 END), 0) AS open_balance,
        COUNT(CASE WHEN i.status != 'paid' THEN 1 END) AS open_invoices
       FROM clients c
       LEFT JOIN invoices i ON i.client_id = c.id AND i.user_id = $1
       WHERE c.user_id = $1 AND c.active = true
       GROUP BY c.id
       ORDER BY c.name`,
      [req.userId]
    );
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch clients' });
  }
});

// GET single client
router.get('/:id', auth, async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM clients WHERE id=$1 AND user_id=$2',
      [req.params.id, req.userId]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Client not found' });
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch client' });
  }
});

// POST create client
router.post('/', auth, async (req, res) => {
  const { name, company, email, phone, address, monthly_rate, service_description } = req.body;
  if (!name) return res.status(400).json({ error: 'Client name is required' });
  try {
    const result = await pool.query(
      `INSERT INTO clients (user_id, name, company, email, phone, address, monthly_rate, service_description)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [req.userId, name, company || null, email || null, phone || null, address || null,
       parseFloat(monthly_rate) || 0, service_description || 'Monthly Services']
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to create client' });
  }
});

// PUT update client
router.put('/:id', auth, async (req, res) => {
  const { name, company, email, phone, address, monthly_rate, service_description, active } = req.body;
  try {
    const result = await pool.query(
      `UPDATE clients SET name=$1, company=$2, email=$3, phone=$4, address=$5,
       monthly_rate=$6, service_description=$7, active=$8
       WHERE id=$9 AND user_id=$10 RETURNING *`,
      [name, company, email, phone, address, parseFloat(monthly_rate) || 0,
       service_description, active !== false, req.params.id, req.userId]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Client not found' });
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: 'Failed to update client' });
  }
});

// DELETE (soft delete) client
router.delete('/:id', auth, async (req, res) => {
  try {
    await pool.query('UPDATE clients SET active=false WHERE id=$1 AND user_id=$2', [req.params.id, req.userId]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to delete client' });
  }
});

module.exports = router;
