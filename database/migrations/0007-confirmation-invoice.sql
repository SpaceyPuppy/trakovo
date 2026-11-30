-- Apply once. Check information_schema first if an earlier installation was interrupted.
ALTER TABLE `Booking`
  ADD COLUMN `invoice_on_confirmation` BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN `confirmation_invoice_mode` VARCHAR(12) NULL,
  ADD COLUMN `confirmation_invoice_error` VARCHAR(500) NULL;
