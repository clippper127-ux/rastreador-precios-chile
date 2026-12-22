-- El despertador del radar (pg_cron, creado a mano) pasa de cada 10 a cada 5 minutos: las ofertas buenas duran poco.
-- Si no existe pg_cron o el trabajo (base local), no hace nada.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    EXECUTE $q$SELECT cron.alter_job(jobid, schedule := '*/5 * * * *') FROM cron.job WHERE jobname = 'radar-despertador'$q$;
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'No se pudo cambiar el despertador del radar: %', SQLERRM;
END $$;
