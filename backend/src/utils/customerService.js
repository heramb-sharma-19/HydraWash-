'use strict';

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const HttpError = require('./httpError');
const { isEmail, isUniversityEmail, isPhone } = require('./helpers');

/**
 * Resolves (or creates) a campus + residence pair and returns location details.
 */
async function resolveLocation(conn, { residence_id, campus_name, residence_name }) {
  if (residence_id !== undefined && residence_id !== null && String(residence_id).trim() !== '') {
    const rid = Number(residence_id);
    if (!Number.isInteger(rid) || rid < 1) {
      throw new HttpError(400, 'Invalid residence_id.');
    }
    const [[row]] = await conn.query(
      `SELECT r.residence_id, r.residence_name, c.campus_name
         FROM residence r
         JOIN campus c ON c.campus_id = r.campus_id
        WHERE r.residence_id = ? LIMIT 1`,
      [rid]
    );
    if (!row) throw new HttpError(400, 'Invalid residence_id.');
    return row;
  }

  const cName = String(campus_name || '').trim();
  const rName = String(residence_name || '').trim();
  if (!cName || !rName) {
    throw new HttpError(400, 'Campus and residence are required.');
  }

  let [[campus]] = await conn.query('SELECT campus_id, campus_name FROM campus WHERE campus_name = ? LIMIT 1', [cName]);
  if (!campus) {
    await conn.query('INSERT IGNORE INTO campus (campus_name) VALUES (?)', [cName]);
    [[campus]] = await conn.query('SELECT campus_id, campus_name FROM campus WHERE campus_name = ? LIMIT 1', [cName]);
  }

  let [[res]] = await conn.query(
    'SELECT residence_id, residence_name FROM residence WHERE campus_id = ? AND residence_name = ? LIMIT 1',
    [campus.campus_id, rName]
  );
  if (!res) {
    await conn.query(
      'INSERT IGNORE INTO residence (campus_id, residence_name) VALUES (?, ?)',
      [campus.campus_id, rName]
    );
    [[res]] = await conn.query(
      'SELECT residence_id, residence_name FROM residence WHERE campus_id = ? AND residence_name = ? LIMIT 1',
      [campus.campus_id, rName]
    );
  }

  return {
    residence_id: res.residence_id,
    residence_name: res.residence_name,
    campus_name: campus.campus_name,
  };
}

/**
 * Resolves a subscription_plan row by numeric ID, exact name, or Student/Staff prefix.
 */
async function resolvePlan(conn, planNameOrId) {
  if (Number.isInteger(Number(planNameOrId)) && Number(planNameOrId) > 0) {
    const [[byId]] = await conn.query('SELECT * FROM subscription_plan WHERE plan_id = ? LIMIT 1', [
      Number(planNameOrId),
    ]);
    if (byId) return byId;
  }

  const name = String(planNameOrId || '').trim();
  if (!name) return null;

  const [[exact]] = await conn.query('SELECT * FROM subscription_plan WHERE plan_name = ? LIMIT 1', [name]);
  if (exact) return exact;

  if (/^staff/i.test(name)) {
    const [[staffPlan]] = await conn.query("SELECT * FROM subscription_plan WHERE plan_name LIKE 'Staff%' LIMIT 1");
    if (staffPlan) return staffPlan;
  }
  if (/^student/i.test(name)) {
    const [[studentPlan]] = await conn.query("SELECT * FROM subscription_plan WHERE plan_name LIKE 'Student%' LIMIT 1");
    if (studentPlan) return studentPlan;
  }
  return null;
}

/**
 * Allocates a unique BAG-XXXX code that is not currently assigned to any customer.
 */
async function generateUniqueBagId(conn) {
  for (let i = 0; i < 8; i++) {
    const candidate = `BAG-${crypto.randomInt(1000, 10000)}`;
    const [[existing]] = await conn.query('SELECT customer_id FROM customer WHERE bag_id = ? LIMIT 1', [candidate]);
    if (!existing) return candidate;
  }
  return `BAG-${Date.now().toString().slice(-6)}`;
}

/**
 * Registers a new customer account inside the caller's transaction.
 */
async function registerCustomerAccount(
  conn,
  body,
  { requireUniversityEmail = false, requirePlan = false, minPasswordLen = 4 } = {}
) {
  const name = String(body.name || '').trim();
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const phone = String(body.phone || '').trim();
  const password = String(body.password || '');
  const rollNumber = body.roll_number ? String(body.roll_number).trim() : null;
  const roomNumber = body.room_number ? String(body.room_number).trim() : null;
  const customBagId = body.bag_id ? String(body.bag_id).trim().toUpperCase() : null;
  const planInput = body.plan_id ?? body.plan;

  if (!name || !email || !phone || !password) {
    throw new HttpError(400, 'Full name, email, phone, and password are required.');
  }
  if (requireUniversityEmail ? !isUniversityEmail(email) : !isEmail(email)) {
    throw new HttpError(
      400,
      requireUniversityEmail
        ? 'Only official university email addresses (e.g., .edu, .edu.in, .ac.in) are permitted.'
        : 'Please enter a valid email address.'
    );
  }
  if (!isPhone(phone)) {
    throw new HttpError(400, 'Please enter a valid 7–15 digit phone number.');
  }
  if (password.length < minPasswordLen) {
    throw new HttpError(400, `Password must be at least ${minPasswordLen} characters.`);
  }

  let matchedPlan = null;
  if (planInput !== undefined && planInput !== null && String(planInput).trim() !== '') {
    matchedPlan = await resolvePlan(conn, planInput);
    if (!matchedPlan) {
      throw new HttpError(400, 'Selected subscription plan does not exist.');
    }
  } else if (requirePlan) {
    throw new HttpError(400, 'Subscription plan is required.');
  }

  const location = await resolveLocation(conn, body);
  const bagId = customBagId || (await generateUniqueBagId(conn));
  const passwordHash = await bcrypt.hash(password, 10);

  let custResult;
  try {
    [custResult] = await conn.query(
      `INSERT INTO customer (bag_id, name, email, phone, roll_number, room_number, password_hash, residence_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [bagId, name, email, phone, rollNumber, roomNumber, passwordHash, location.residence_id]
    );
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      throw new HttpError(409, 'Email or Bag ID is already registered.');
    }
    throw err;
  }

  const customerId = custResult.insertId;
  if (matchedPlan) {
    await conn.query(
      `INSERT INTO customer_subscription (customer_id, plan_id, start_date, end_date)
       VALUES (?, ?, CURDATE(), DATE_ADD(CURDATE(), INTERVAL ? DAY))`,
      [customerId, matchedPlan.plan_id, matchedPlan.validity_days]
    );
  }

  return {
    success: true,
    registered_id: customerId,
    customer_id: customerId,
    bag_id: bagId,
    name,
    email,
    phone,
    roll_number: rollNumber,
    room_number: roomNumber,
    campus: location.campus_name,
    campus_name: location.campus_name,
    residence: location.residence_name,
    residence_name: location.residence_name,
    plan: matchedPlan?.plan_name || null,
    plan_name: matchedPlan?.plan_name || null,
    wash_cycles: matchedPlan?.wash_cycles ?? null,
    cycles_total: matchedPlan?.wash_cycles ?? null,
    cycles_used: 0,
    cycles_left: matchedPlan?.wash_cycles ?? null,
    account_status: 'Active',
    message: 'User registered successfully in database.',
  };
}

/**
 * Deletes an existing customer and cleans up dependent records inside the caller's transaction.
 */
async function deleteCustomerAccount(conn, rawCustomerId) {
  const customerId = Number(rawCustomerId);
  if (!Number.isInteger(customerId) || customerId < 1) {
    throw new HttpError(400, 'Valid customer ID is required.');
  }

  const [[cust]] = await conn.query(
    'SELECT customer_id, bag_id, name, email FROM customer WHERE customer_id = ? LIMIT 1 FOR UPDATE',
    [customerId]
  );
  if (!cust) {
    throw new HttpError(404, 'Customer not found.');
  }

  await conn.query('UPDATE complaint SET customer_id = NULL WHERE customer_id = ?', [customerId]);
  await conn.query('DELETE FROM notification WHERE customer_id = ?', [customerId]);
  await conn.query('DELETE FROM account_deletion_request WHERE customer_id = ?', [customerId]);
  await conn.query('DELETE FROM laundry_order WHERE customer_id = ?', [customerId]);
  await conn.query('DELETE FROM customer_subscription WHERE customer_id = ?', [customerId]);
  await conn.query('DELETE FROM customer WHERE customer_id = ?', [customerId]);

  return {
    ok: true,
    customer_id: cust.customer_id,
    bag_id: cust.bag_id,
    name: cust.name,
    email: cust.email,
    message: `Deleted user ${cust.name} (#${cust.customer_id} · ${cust.bag_id}).`,
  };
}

module.exports = {
  resolveLocation,
  resolvePlan,
  generateUniqueBagId,
  registerCustomerAccount,
  deleteCustomerAccount,
};
