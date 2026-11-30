-- Apply to an existing billing schema after backing it up. Check that
-- Invoice.pdf_document is absent before running the ALTER statement.
ALTER TABLE `Invoice` ADD COLUMN `pdf_document` LONGBLOB NULL;

CREATE TABLE IF NOT EXISTS `InvoiceDelivery` (
  `id` VARCHAR(36) NOT NULL,
  `invoice_id` VARCHAR(191) NOT NULL,
  `recipient` VARCHAR(254) NOT NULL,
  `actor` VARCHAR(191) NOT NULL,
  `status` VARCHAR(12) NOT NULL,
  `detail` VARCHAR(500) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `InvoiceDelivery_invoice_created_idx` (`invoice_id`, `created_at`),
  CONSTRAINT `InvoiceDelivery_invoice_fkey` FOREIGN KEY (`invoice_id`) REFERENCES `Invoice` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
