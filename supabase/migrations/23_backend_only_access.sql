-- Hotbox authenticates through its server. Browser roles must not access
-- app data through PostgREST, including via the legacy owner-executed views.
-- Scope existing objects explicitly so PostGIS and unrelated schemas are untouched.
DO $access$
DECLARE
  clients text := 'PUBLIC';
  client_role text;
  app_table text;
  app_tables text[] := ARRAY[
    'addresses', 'audit_logs', 'claims', 'courier_companies', 'custody_ledger',
    'digital_boxes', 'enterprise_accounts', 'enterprise_api_keys',
    'hotbox_migrations', 'hub_applications', 'hub_inspections', 'hub_staff',
    'hub_storage_bays', 'hubs', 'legacy_box_link_requests', 'legacy_link_remittances',
    'notifications', 'password_resets', 'payment_intents', 'postcode_cache',
    'pricing_rules', 'proof_of_address_certificates', 'relocations', 'riders',
    'shipments', 'system_settings', 'transactions', 'users',
    'verification_codes', 'verification_records', 'wallets', 'webhook_delivery_logs', 'webhooks'
  ];
BEGIN
  -- Plain PostgreSQL development databases may not have Supabase roles.
  FOR client_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')
  LOOP
    clients := clients || format(', %I', client_role);
  END LOOP;

  -- These tables exist on some older installations only.
  FOREACH app_table IN ARRAY ARRAY[
    'enterprise_invoices', 'manifests', 'support_tickets', 'user_saved_hubs'
  ] LOOP
    IF to_regclass(format('public.%I', app_table)) IS NOT NULL THEN
      app_tables := array_append(app_tables, app_table);
    END IF;
  END LOOP;

  FOREACH app_table IN ARRAY app_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', app_table);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %s', app_table, clients);
  END LOOP;
  EXECUTE format('REVOKE ALL ON TABLE public.hosts, public.parcels, public.parcel_events FROM %s', clients);
  EXECUTE format('REVOKE ALL ON SEQUENCE public.digital_box_number_seq, public.hub_application_ref_seq FROM %s', clients);
  EXECUTE format('REVOKE EXECUTE ON FUNCTION public.audit_trigger_func() FROM %s', clients);

  -- Future tables, views and sequences made by this migration owner in public
  -- require explicit grants to client roles. Preserve service_role access.
  EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %s', clients);
  EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %s', clients);
END
$access$;
