-- La app y el worker entran con conexión directa; nadie usa la API pública de tablas de Supabase (PostgREST).
-- La política profiles_update_own dejaba que cualquier usuario con sesión cambiara TODAS las columnas de su perfil
-- con la clave pública, incluida is_admin. Se cierra la vía completa; el login (Supabase Auth) no depende de esto.
DROP POLICY IF EXISTS profiles_update_own ON public.profiles;
--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
