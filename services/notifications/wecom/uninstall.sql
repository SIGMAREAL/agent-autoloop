BEGIN;
SET LOCAL lock_timeout='1500ms';
DROP TRIGGER IF EXISTS petwins_wecom_delivery_signal ON public.petwins_ops_notification_deliveries;
DROP FUNCTION IF EXISTS public.petwins_wecom_delivery_signal();
COMMIT;
