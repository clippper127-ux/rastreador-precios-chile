const LOGO: [RegExp, string][] = [
  [/ahumada/i, "ahumada"],
  [/cruz ?verde/i, "cruzverde"],
  [/salcobrand/i, "salcobrand"],
  [/meki/i, "meki"],
  [/farmex/i, "farmex"],
  [/novasalud/i, "novasalud"],
  [/qu[ií]mico/i, "elquimico"],
  [/\bsimi\b/i, "drsimi"],
];

const BOX = "size-9 shrink-0 rounded-[8px] border";

/** Logo de la farmacia, o sus iniciales si no lo tengo. Decorativo: su nombre siempre va escrito al lado. */
export function PharmacyLogo({ store }: { store: string }) {
  const id = LOGO.find(([re]) => re.test(store))?.[1];
  if (!id)
    return (
      <span aria-hidden className={`${BOX} grid place-items-center bg-muted text-xs font-semibold text-muted-foreground`}>
        {(store.match(/\p{Lu}/gu) ?? []).slice(0, 2).join("")}
      </span>
    );
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={`/farmacias/${id}.png`} alt="" width={36} height={36} loading="lazy" className={`${BOX} bg-white object-contain`} />;
}
