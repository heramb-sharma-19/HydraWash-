-- Authentic inspection queries for MySQL Workbench (hydrawash_db)
USE hydrawash_db;

-- 1. All registered users with Bag ID, roll number, room number, campus & residence
SELECT c.customer_id AS registered_id, c.bag_id, c.name, c.email, c.phone, c.roll_number, c.room_number,
       ca.campus_name, r.residence_name, c.account_status, c.created_at
  FROM customer c
  JOIN residence r ON r.residence_id = c.residence_id
  JOIN campus ca   ON ca.campus_id   = r.campus_id
 ORDER BY c.customer_id DESC;

-- 2. Staff / Admin accounts
SELECT staff_id, name, email, role, campus_id, is_active FROM staff ORDER BY staff_id;

-- 3. Live subscription quotas, staff queue, order summaries (with QR codes), items & reports
SELECT * FROM v_customer_quota;
SELECT * FROM v_staff_queue;
SELECT * FROM v_order_summary ORDER BY order_date DESC;
SELECT * FROM v_order_item_details ORDER BY order_id DESC, order_item_id;
SELECT * FROM v_order_tracking ORDER BY order_id DESC;
SELECT * FROM v_daily_report ORDER BY day DESC;

-- 4. Deliveries, payments, complaints, status audit history & customer notifications
SELECT d.delivery_id, o.order_code, d.delivery_type, d.handover_point, d.status, d.scheduled_time, d.actual_time, s.name AS handled_by
  FROM delivery d
  JOIN laundry_order o ON o.order_id = d.order_id
  LEFT JOIN staff s ON s.staff_id = d.staff_id
 ORDER BY d.delivery_id DESC;

SELECT p.payment_id, p.order_id, p.subscription_id, p.amount, p.mode, p.status, p.txn_ref, p.paid_at
  FROM payment p
 ORDER BY p.payment_id DESC;

SELECT cp.complaint_id, cp.ticket_code, cp.issue_type, cp.description, cp.status,
       o.order_code, c.name AS customer_name, c.bag_id, r.residence_name, cp.created_at
  FROM complaint cp
  LEFT JOIN laundry_order o ON o.order_id = cp.order_id
  LEFT JOIN customer c      ON c.customer_id = cp.customer_id
  LEFT JOIN residence r     ON r.residence_id = cp.residence_id
 ORDER BY cp.created_at DESC;

SELECT * FROM order_status_history ORDER BY history_id DESC;
SELECT * FROM notification ORDER BY notification_id DESC;
