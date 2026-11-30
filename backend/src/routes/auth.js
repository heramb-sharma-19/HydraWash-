const router = require('express').Router();
const bcrypt = require('bcryptjs');
const db = require('../config/db');
const { sign, requireAuth } = require('../middleware/auth');
const asyncHandler = require('../utils/asyncHandler');
const HttpError = require('../utils/httpError');
const { requireFields } = require('../utils/helpers');
const { registerCustomerAccount } = require('../utils/customerService');

// POST /api/auth/register  (Admin-only: user registration is restricted to Admins)
router.post('/register', requireAuth('Admin'), asyncHandler(async (req, res) => {
  requireFields(req.body, ['name', 'email', 'phone', 'password', 'bag_id', 'residence_id']);
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const created = await registerCustomerAccount(conn, req.body, {
      requireUniversityEmail: false,
      requirePlan: false,
      minPasswordLen: 4,
    });
    await conn.commit();
    const token = process.env.JWT_SECRET ? sign({ id: created.customer_id, role: 'customer' }) : null;
    res.status(201).json({ ...created, token });
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
}));

// POST /api/auth/login  (student)
router.post('/login', asyncHandler(async (req, res) => {
  requireFields(req.body, ['email', 'password']);
  const [[c]] = await db.query(
    'SELECT customer_id, name, password_hash, account_status FROM customer WHERE email = ?',
    [String(req.body.email).trim().toLowerCase()]
  );
  const ok = c && c.account_status !== 'Deleted' && await bcrypt.compare(String(req.body.password), c.password_hash);
  if (!ok) throw new HttpError(401, 'Invalid email or password');   // same message for both cases
  res.json({ token: sign({ id: c.customer_id, role: 'customer' }), name: c.name });
}));

// POST /api/auth/staff/login  (admin / operator / delivery)
router.post('/staff/login', asyncHandler(async (req, res) => {
  requireFields(req.body, ['email', 'password']);
  const [[s]] = await db.query(
    'SELECT staff_id, name, role, password_hash, is_active FROM staff WHERE email = ?',
    [String(req.body.email).trim().toLowerCase()]
  );
  const ok = s && s.is_active && await bcrypt.compare(String(req.body.password), s.password_hash);
  if (!ok) throw new HttpError(401, 'Invalid email or password');
  res.json({ token: sign({ id: s.staff_id, role: s.role }), name: s.name, role: s.role });
}));

module.exports = router;
