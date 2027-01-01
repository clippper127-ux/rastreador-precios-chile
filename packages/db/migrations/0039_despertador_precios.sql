-- El despertador del radar (pg_cron, creado a mano) también lanza los precios cada 4 horas y Belsport cada 6:
-- GitHub se saltaba la mitad de sus horarios. Se copia el mismo comando cambiando solo el workflow (la clave sigue en Vault).
-- Si no existe pg_cron o el trabajo del radar (base local), no hace nada.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    EXECUTE $q$SELECT cron.schedule('precios-despertador', '17 */4 * * *', replace(command, '/radar.yml/', '/worker.yml/')) FROM cron.job WHERE jobname = 'radar-despertador' AND command LIKE '%/radar.yml/%'$q$;
    EXECUTE $q$SELECT cron.schedule('catalogos-despertador', '41 */6 * * *', replace(command, '/radar.yml/', '/catalogos.yml/')) FROM cron.job WHERE jobname = 'radar-despertador' AND command LIKE '%/radar.yml/%'$q$;
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'No se pudieron crear los despertadores de precios: %', SQLERRM;
END $$;
