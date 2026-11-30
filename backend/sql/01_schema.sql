-- =====================================================================
-- HydraWash | Normalized 3NF Schema | MySQL 8.x / MySQL Workbench
-- Run in MySQL Workbench: open this file, then press the lightning bolt.
-- Matches schema.sql 1:1 with CASCADE/SET NULL constraints & QR columns.
-- =====================================================================
DROP DATABASE IF EXISTS hydrawash_db;
CREATE DATABASE hydrawash_db
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;
USE hydrawash_db;

-- ---------- 1. LOCATION (Normalised: Residence -> Campus) ------------
CREATE TABLE campus (
  campus_id   INT AUTO_INCREMENT PRIMARY KEY,
  campus_name VARCHAR(100) NOT NULL UNIQUE
) ENGINE=InnoDB;

CREATE TABLE residence (
  residence_id   INT AUTO_INCREMENT PRIMARY KEY,
  campus_id      INT NOT NULL,
  residence_name VARCHAR(80) NOT NULL,
  UNIQUE KEY uq_campus_residence (campus_id, residence_name),
  CONSTRAINT fk_residence_campus
    FOREIGN KEY (campus_id) REFERENCES campus(campus_id)
    ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB;

-- ---------- 2. PEOPLE (Customers & Staff) ----------------------------
CREATE TABLE customer (
  customer_id    INT AUTO_INCREMENT PRIMARY KEY,
  bag_id         VARCHAR(20) NOT NULL UNIQUE,
  name           VARCHAR(100) NOT NULL,
  email          VARCHAR(120) NOT NULL UNIQUE,
  phone          VARCHAR(20) NOT NULL,
  roll_number    VARCHAR(30) NULL,
  room_number    VARCHAR(30) NULL,
  password_hash  VARCHAR(255) NOT NULL,
  residence_id   INT NOT NULL,
  profile_photo  VARCHAR(255) NULL,
  account_status ENUM('Active','DeletionRequested','Deleted') NOT NULL DEFAULT 'Active',
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_customer_residence
    FOREIGN KEY (residence_id) REFERENCES residence(residence_id)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  INDEX idx_customer_phone (phone),
  INDEX idx_customer_email (email)
) ENGINE=InnoDB;

CREATE TABLE staff (
  staff_id      INT AUTO_INCREMENT PRIMARY KEY,
  name          VARCHAR(100) NOT NULL,
  email         VARCHAR(120) NOT NULL UNIQUE,
  phone         VARCHAR(20) NULL,
  password_hash VARCHAR(255) NOT NULL,
  role          ENUM('Admin','Operator','Delivery') NOT NULL,
  campus_id     INT NOT NULL,
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  CONSTRAINT fk_staff_campus
    FOREIGN KEY (campus_id) REFERENCES campus(campus_id)
    ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB;

-- ---------- 3. SUBSCRIPTION PLANS ------------------------------------
CREATE TABLE subscription_plan (
  plan_id       INT AUTO_INCREMENT PRIMARY KEY,
  plan_name     VARCHAR(80) NOT NULL UNIQUE,
  wash_cycles   INT NULL CHECK (wash_cycles IS NULL OR wash_cycles > 0),
  price         DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  validity_days INT NOT NULL CHECK (validity_days > 0)
) ENGINE=InnoDB;

CREATE TABLE customer_subscription (
  subscription_id INT AUTO_INCREMENT PRIMARY KEY,
  customer_id     INT NOT NULL,
  plan_id         INT NOT NULL,
  cycles_used     INT NOT NULL DEFAULT 0 CHECK (cycles_used >= 0),
  start_date      DATE NOT NULL,
  end_date        DATE NOT NULL,
  status          ENUM('Active','Expired') NOT NULL DEFAULT 'Active',
  CONSTRAINT fk_sub_customer
    FOREIGN KEY (customer_id) REFERENCES customer(customer_id)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT fk_sub_plan
    FOREIGN KEY (plan_id) REFERENCES subscription_plan(plan_id)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  INDEX idx_sub_customer (customer_id, status)
) ENGINE=InnoDB;

-- ---------- 4. SERVICE & ITEM CATALOGUE ------------------------------
CREATE TABLE service (
  service_id     INT AUTO_INCREMENT PRIMARY KEY,
  service_name   VARCHAR(50) NOT NULL UNIQUE,
  description    VARCHAR(255) NULL,
  price_per_item DECIMAL(8,2) NOT NULL DEFAULT 0.00,
  is_active      BOOLEAN NOT NULL DEFAULT TRUE
) ENGINE=InnoDB;

CREATE TABLE item (
  item_id   INT AUTO_INCREMENT PRIMARY KEY,
  item_name VARCHAR(60) NOT NULL UNIQUE,
  category  ENUM('Topwear','Bottomwear','Innerwear','Bedding','Other') NOT NULL,
  icon      VARCHAR(100) NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
) ENGINE=InnoDB;

-- ---------- 5. ORDERS, PAYMENTS, LINE ITEMS, AUDIT & DELIVERIES ------
CREATE TABLE laundry_order (
  order_id        INT AUTO_INCREMENT PRIMARY KEY,
  order_code      CHAR(6) NOT NULL UNIQUE,
  qr_code         VARCHAR(64) NULL,
  customer_id     INT NOT NULL,
  subscription_id INT NULL,
  order_date      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  pickup_date     DATE NULL,
  delivery_date   DATE NULL,
  delivery_option VARCHAR(60) NULL,
  status          ENUM('Created','Pending','Accepted','Reverted','Ready','Delivered') NOT NULL DEFAULT 'Created',
  total_count     INT NOT NULL DEFAULT 0,
  total_amount    DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  payment_mode    ENUM('subscription','direct') NOT NULL DEFAULT 'subscription',
  remarks         VARCHAR(255) NULL,
  updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_order_customer
    FOREIGN KEY (customer_id) REFERENCES customer(customer_id)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT fk_order_subscription
    FOREIGN KEY (subscription_id) REFERENCES customer_subscription(subscription_id)
    ON DELETE SET NULL ON UPDATE CASCADE,
  INDEX idx_order_customer (customer_id, status, order_date),
  INDEX idx_order_status   (status, order_date),
  INDEX idx_order_qr       (qr_code)
) ENGINE=InnoDB;

CREATE TABLE payment (
  payment_id      INT AUTO_INCREMENT PRIMARY KEY,
  subscription_id INT NULL,
  order_id        INT NULL,
  amount          DECIMAL(10,2) NOT NULL,
  mode            ENUM('UPI','Card','NetBanking','Cash') NOT NULL,
  status          ENUM('Pending','Success','Failed','Refunded') NOT NULL DEFAULT 'Pending',
  txn_ref         VARCHAR(60) NULL,
  paid_at         DATETIME NULL,
  CONSTRAINT fk_payment_sub
    FOREIGN KEY (subscription_id) REFERENCES customer_subscription(subscription_id)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT fk_payment_order
    FOREIGN KEY (order_id) REFERENCES laundry_order(order_id)
    ON DELETE CASCADE ON UPDATE CASCADE,
  INDEX idx_payment_order (order_id, status)
) ENGINE=InnoDB;

CREATE TABLE order_item (
  order_item_id INT AUTO_INCREMENT PRIMARY KEY,
  order_id      INT NOT NULL,
  item_id       INT NOT NULL,
  service_id    INT NOT NULL,
  quantity      INT NOT NULL CHECK (quantity > 0),
  unit_price    DECIMAL(8,2) NOT NULL DEFAULT 0.00,
  subtotal      DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  UNIQUE KEY uq_order_item_service (order_id, item_id, service_id),
  CONSTRAINT fk_oi_order
    FOREIGN KEY (order_id) REFERENCES laundry_order(order_id)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT fk_oi_item
    FOREIGN KEY (item_id) REFERENCES item(item_id)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT fk_oi_service
    FOREIGN KEY (service_id) REFERENCES service(service_id)
    ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB;

CREATE TABLE order_status_history (
  history_id INT AUTO_INCREMENT PRIMARY KEY,
  order_id   INT NOT NULL,
  old_status VARCHAR(20) NULL,
  new_status VARCHAR(20) NOT NULL,
  changed_by INT NULL,
  note       VARCHAR(255) NULL,
  changed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_history_order
    FOREIGN KEY (order_id) REFERENCES laundry_order(order_id)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT fk_history_staff
    FOREIGN KEY (changed_by) REFERENCES staff(staff_id)
    ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB;

CREATE TABLE delivery (
  delivery_id    INT AUTO_INCREMENT PRIMARY KEY,
  order_id       INT NOT NULL,
  staff_id       INT NULL,
  delivery_type  ENUM('Pickup','Delivery') NOT NULL,
  handover_point VARCHAR(60) NULL,
  scheduled_time DATETIME NOT NULL,
  actual_time    DATETIME NULL,
  status         ENUM('Scheduled','Completed','Missed','Cancelled') NOT NULL DEFAULT 'Scheduled',
  CONSTRAINT fk_delivery_order
    FOREIGN KEY (order_id) REFERENCES laundry_order(order_id)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT fk_delivery_staff
    FOREIGN KEY (staff_id) REFERENCES staff(staff_id)
    ON DELETE SET NULL ON UPDATE CASCADE,
  INDEX idx_delivery_order (order_id),
  INDEX idx_delivery_type_status (delivery_type, status)
) ENGINE=InnoDB;

-- ---------- 6. NOTIFICATIONS, COMPLAINTS & ACCOUNT DELETION ----------
CREATE TABLE notification (
  notification_id INT AUTO_INCREMENT PRIMARY KEY,
  customer_id     INT NOT NULL,
  order_id        INT NULL,
  title           VARCHAR(100) NOT NULL,
  message         VARCHAR(255) NOT NULL,
  is_read         BOOLEAN NOT NULL DEFAULT FALSE,
  created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_notif_customer
    FOREIGN KEY (customer_id) REFERENCES customer(customer_id)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT fk_notif_order
    FOREIGN KEY (order_id) REFERENCES laundry_order(order_id)
    ON DELETE SET NULL ON UPDATE CASCADE,
  INDEX idx_notif_customer (customer_id, is_read, created_at)
) ENGINE=InnoDB;

CREATE TABLE account_deletion_request (
  request_id   INT AUTO_INCREMENT PRIMARY KEY,
  customer_id  INT NOT NULL,
  reason       VARCHAR(255) NULL,
  status       ENUM('Pending','Approved','Rejected') NOT NULL DEFAULT 'Pending',
  requested_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  processed_by INT NULL,
  processed_at DATETIME NULL,
  CONSTRAINT fk_delreq_customer
    FOREIGN KEY (customer_id) REFERENCES customer(customer_id)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT fk_delreq_staff
    FOREIGN KEY (processed_by) REFERENCES staff(staff_id)
    ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB;

CREATE TABLE complaint (
  complaint_id INT AUTO_INCREMENT PRIMARY KEY,
  ticket_code  VARCHAR(20) NOT NULL UNIQUE,
  customer_id  INT NULL,
  order_id     INT NULL,
  residence_id INT NULL,
  issue_type   VARCHAR(100) NOT NULL,
  description  TEXT NOT NULL,
  status       ENUM('Pending','In Review','Resolved','Closed') NOT NULL DEFAULT 'Pending',
  handled_by   INT NULL,
  created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  resolved_at  DATETIME NULL,
  CONSTRAINT fk_complaint_customer
    FOREIGN KEY (customer_id) REFERENCES customer(customer_id)
    ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT fk_complaint_order
    FOREIGN KEY (order_id) REFERENCES laundry_order(order_id)
    ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT fk_complaint_residence
    FOREIGN KEY (residence_id) REFERENCES residence(residence_id)
    ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT fk_complaint_staff
    FOREIGN KEY (handled_by) REFERENCES staff(staff_id)
    ON DELETE SET NULL ON UPDATE CASCADE,
  INDEX idx_complaint_status (status, created_at)
) ENGINE=InnoDB;
