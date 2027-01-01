-- The delivery table remains the durable source. Never put row values on a public channel.
BEGIN;
SET LOCAL lock_timeout='1500ms';
SET LOCAL statement_timeout='10s';
CREATE FUNCTION public.petwins_wecom_delivery_signal() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM pg_notify('petwins_wecom_delivery','');
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.petwins_wecom_delivery_signal() FROM PUBLIC;
CREATE TRIGGER petwins_wecom_delivery_signal AFTER INSERT ON public.petwins_ops_notification_deliveries
 FOR EACH ROW WHEN (NEW.channel IN ('wechat_work','wechat_work_morph_review'))
 EXECUTE FUNCTION public.petwins_wecom_delivery_signal();
COMMIT;
